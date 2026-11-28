from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from kb_evals.answers import JudgeError
from kb_evals.harness import database_url, evaluate_answers
from kb_evals.models import GoldenRecord


class FakeApp:
    """Answers every question with one cited sentence, as the chat API would."""

    async def post(self, path: str, json: dict) -> SimpleNamespace:
        body = (
            'event: session\ndata: {"sessionId": "s"}\n\n'
            'event: done\ndata: {"stopReason": "end_turn"}\n\n'
        )
        return SimpleNamespace(text=body, raise_for_status=lambda: None)

    async def get(self, path: str) -> SimpleNamespace:
        message = {"content": "an answer", "citations": [{"title": "handbook.md"}]}
        return SimpleNamespace(json=lambda: {"messages": [message]})


def test_a_judge_failure_is_recorded_and_the_run_goes_on() -> None:
    asked = []

    async def judge(question: str, answer: str, facts: list[str]) -> list[bool]:
        asked.append(question)
        if question == "first?":
            raise JudgeError("judge must return 2 booleans")
        return [True] * len(facts)

    records = [
        GoldenRecord("a", "first?", ["x", "y"], ["handbook.md"], ["e"]),
        GoldenRecord("b", "second?", ["z"], ["handbook.md"], ["e"]),
    ]
    scores = asyncio.run(evaluate_answers(FakeApp(), records, judge))
    assert asked == ["first?", "second?"]
    assert scores[0].supported is None
    assert scores[0].judge_error == "judge must return 2 booleans"
    assert scores[1].supported == [True] and scores[1].judge_error is None


@pytest.mark.parametrize(
    ("server", "expected"),
    [
        ("postgresql://u:p@localhost:5432/postgres", "postgresql://u:p@localhost:5432/kb"),
        ("postgresql://u@db/postgres?sslmode=require", "postgresql://u@db/kb?sslmode=require"),
        (
            "postgresql://postgres@/postgres?host=/var/run/postgresql",
            "postgresql://postgres@/kb?host=/var/run/postgresql",
        ),
    ],
)
def test_database_url_replaces_only_the_database_name(server: str, expected: str) -> None:
    assert database_url(server, "kb") == expected
