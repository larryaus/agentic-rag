from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from kb_evals.answers import (
    JUDGE_PROMPT,
    JudgeError,
    LlmJudge,
    parse_verdict,
    report_answers,
    score_answer,
    summarize_answers,
)
from kb_evals.models import GoldenRecord


def test_verdict_takes_the_last_object_after_any_thinking() -> None:
    reply = '<think>maybe {"supported": [false]}</think> Sure: {"supported": [true, false]}'
    assert parse_verdict(reply, 2) == [True, False]


@pytest.mark.parametrize(
    "reply",
    [
        "no json",
        '{"supported": [true]}',
        '{"supported": [1, 0]}',
        '{"other": []}',
        "{supported: [true, false]}",
    ],
)
def test_verdict_must_be_one_boolean_per_fact(reply: str) -> None:
    with pytest.raises(JudgeError):
        parse_verdict(reply, 2)


def judge_client(content: str, finish_reason: str = "stop", seen: dict | None = None):
    async def create(**request):
        if seen is not None:
            seen.update(request)
        message = SimpleNamespace(content=content)
        return SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason=finish_reason)])

    return SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))


def test_judge_sends_numbered_facts_and_their_count_at_temperature_zero() -> None:
    seen: dict = {}
    client = judge_client('{"supported": [true, true]}', seen=seen)
    verdict = asyncio.run(LlmJudge(client, "judge")("q?", "an answer", ["one", "two"]))
    assert verdict == [True, True]
    assert seen["model"] == "judge" and seen["temperature"] == 0
    assert seen["messages"][0]["content"] == JUDGE_PROMPT
    # A question in two parts with one fact was judged per part (failures.md #2).
    assert "exactly 2 booleans" in seen["messages"][1]["content"]
    assert seen["messages"][1]["content"].endswith("\n1. one\n2. two")


def test_judge_reports_a_reply_cut_off_by_its_token_limit() -> None:
    # A reasoning judge can spend the whole budget thinking (failures.md #3).
    client = judge_client("", finish_reason="length")
    with pytest.raises(JudgeError, match="token limit"):
        asyncio.run(LlmJudge(client, "judge")("q?", "an answer", ["one"]))


def covered(id: str = "c") -> GoldenRecord:
    return GoldenRecord(id, "q", ["a", "b"], ["handbook.md"], ["e"])


def uncovered(id: str = "u") -> GoldenRecord:
    return GoldenRecord(id, "q", ["declines"], [], [])


def reply(*cited: str, stop: str = "end_turn") -> dict:
    return {"text": "t", "stopReason": stop, "citations": list(cited)}


def test_scores_facts_citations_and_refusals() -> None:
    scores = [
        score_answer(covered("good"), reply("handbook.md", "handbook.md"), [True, True]),
        score_answer(covered("mixed"), reply("faq.md", "handbook.md"), [True, False]),
        score_answer(covered("uncited"), reply(), [False, False]),
        score_answer(uncovered("declined"), reply(), [True]),
        score_answer(uncovered("answered"), reply("faq.md"), [True]),
        score_answer(covered("broken"), reply(stop="error"), [False, False]),
    ]
    assert scores[0].cited == ["handbook.md"]  # Repeated citations count once.
    assert summarize_answers(scores) == {
        "fact_recall": 0.375,
        "cites_expected_source": 0.5,
        "citation_precision": 0.75,
        "refusal": 0.5,
        "errors": 1.0,
        "judge_failures": 0.0,
    }
    text = report_answers("Answers", summarize_answers(scores), scores)
    assert "| mixed | 1/2 | faq.md, handbook.md | end_turn |" in text
    assert "| declined | 1/1 | none | end_turn |" in text


def test_a_judge_failure_is_counted_and_left_out_of_the_judged_metrics() -> None:
    failure = "judge must return 2 booleans"
    scores = [
        score_answer(covered("judged"), reply("handbook.md"), [True, False]),
        score_answer(covered("unjudged"), reply("handbook.md"), None, failure),
        score_answer(uncovered("declined"), reply(), [True]),
        score_answer(uncovered("unjudged-refusal"), reply(), None, "cut off"),
    ]
    summary = summarize_answers(scores)
    assert summary["fact_recall"] == 0.5  # Only the judged covered answer counts.
    assert summary["cites_expected_source"] == 1.0  # Citations need no judge.
    assert summary["refusal"] == 1.0
    assert summary["judge_failures"] == 2.0
    text = report_answers("Answers", summary, scores)
    assert f"| unjudged | judge failed: {failure} | handbook.md | end_turn |" in text
