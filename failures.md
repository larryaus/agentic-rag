# Failures

What broke, how it was found, how to verify a fix, and what is still open. Each entry
links to the golden question that reproduces it, so a fix is checked against the same
input that exposed it.

## Run: 2026-11-27, local qwen3:8b

| | |
|---|---|
| Chat model | `qwen3:8b` through Ollama, `num_ctx` 16384 (M1 Pro, 16 GB) |
| Judge | the same model (`JUDGE_MODEL` unset) |
| Embeddings | `nomic-embed-text` |
| Dataset | `evals/datasets/golden.json`, 24 questions (22 covered, 2 out of scope) |
| Fact recall | 1.0 on the 22 questions the judge scored |
| Cites expected source | 1.0 |
| Citation precision | 1.0 |
| Refusal | 0.5 (1 of 2 out-of-scope questions), see #1 |
| Judge failures | 2 of 24, see #2 and #3 |
| Latency | 55 s per question on average; 40 s with one search, 76 s with two, 95 s with three |
| Tokens per question | 5,494 input and 589 output on average; input grows by ~3.3K per extra search |

Every answer was also reviewed against the source documents (not yet checked by a
person). On the 22 questions the judge scored, that review agreed with the judge on all
22: 95% Wilson interval 85% to 100%. The two answers the judge could not score were both
correct.

`python -m kb_evals answers` stops at the first judge failure (#2), so these numbers come
from the same flow with judge failures recorded per question instead of ending the run.

## #1 An out-of-scope answer cites passages that do not answer it

- **Input:** "What is the company's parental leave policy?" (`oos-parental-leave`)
- **Output:** says parental leave is not covered, then cites handbook passages. In the
  scored run it ended with `[ref:1][ref:2]…[ref:8]`, every retrieved passage, as evidence
  that none of them mention parental leave.
- **What is wrong:** the reader sees sources under an answer that has none. Asked 6 times,
  it cited something every time: 3 times as evidence of absence, twice listing annual or
  personal leave as "related" policies (a reader can take personal leave, unpaid and at
  most 5 days, as the answer), and once only to list the leave types the handbook does
  cover. `oos-stock-options` answered cleanly 6 of 6: nothing in the documents is close
  to stock options, while parental leave retrieves the handbook's leave rules.
- **Cause:** `backend/src/kb_assistant/core/prompts.py:5-6`. Rule 2 says to say plainly
  when the knowledge base has no answer; rule 3 says to cite every factual sentence. The
  model treats "the documents do not cover this" as a factual sentence and cites it.
- **Fix to try:** rule 2 says what a refusal cites: nothing.
- **Verify:** `oos-parental-leave` and `oos-stock-options` 5 times each before and after
  (refusal must reach 10/10), then the full set, so covered answers keep citing.
- **Status:** open.

## #2 The judge scores the question's parts instead of the facts, and the run stops

- **Input:** "How do I get an invoice, and how long do I have to ask for one?"
  (`faq-invoice`), one expected fact.
- **Output:** the answer is correct. The judge returns `{"supported": [true, true]}`,
  one verdict per part of the question, 3 times out of 3 at temperature 0.
- **What is wrong:** `parse_verdict` (`evals/src/kb_evals/answers.py:25`) rejects the
  count with `ValueError`, nothing in `evaluate_answers`
  (`evals/src/kb_evals/harness.py:150`) catches it, and the whole run ends with no
  report. The prompt's example, `[true, false]`, also shows two values.
- **Fix to try:** the judge prompt states the exact count ("return exactly N booleans,
  one per numbered fact"), and the harness records a judge failure on the question and
  reports a count of them instead of ending the run.
- **Verify:** `faq-invoice` judged 5 times returns one boolean each time; a forced judge
  error still produces a report.
- **Status:** open.

## #3 The judge spends its token budget thinking and returns nothing

- **Input:** "What information must an escalation include?"
  (`support-escalation-contents`), one fact listing six items.
- **Output:** the answer is correct and lists all six. The judge stops at
  `finish_reason=length` after 512 tokens with empty content, 3 times out of 3.
- **What is wrong:** `max_tokens=512` (`evals/src/kb_evals/answers.py:60`) is too small
  for a reasoning model checking six items. With `JUDGE_MODEL` unset, the model being
  evaluated also judges itself.
- **Fix to try:** a judge that is not the evaluated model and does not reason at length,
  or a larger budget; record the judge's `finish_reason` so a truncated verdict is
  reported as such.
- **Verify:** `support-escalation-contents` judged 5 times returns a verdict each time.
- **Status:** open.

## Known gaps in the evaluation

- **The set is too easy to compare models.** A local 8B model scores 1.0 on every
  answer metric, so a cheaper or different model would show no difference. Harder and
  real questions are needed before it can tell which tasks a model change breaks.
- **The judge checks only the expected facts.** Statements the answer adds are not
  checked against the sources. The review found two small unsupported additions: in
  `faq-invoice`, "if you miss this window, you may no longer be able to request an
  invoice"; in `faq-model-training`, "without your consent", where the FAQ says data
  leaves the workspace only with an administrator's authorization.
- **The judge is not calibrated.** Its agreement with person-checked labels has not
  been measured.
