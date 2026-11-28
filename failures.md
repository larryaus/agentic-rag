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

`python -m kb_evals answers` then stopped at the first judge failure (#2, since fixed), so these numbers come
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
- **Verify:** `oos-parental-leave` and `oos-stock-options` 5 times each before and after
  (refusal must reach 10/10), then the full set, so covered answers keep citing. The
  same two questions in Chinese, 3 times each, so a refusal stays in the user's language.
- **Tried (2026-11-28, qwen3:8b; each a change to rule 2):**

  | Rule 2 ends with | Parental leave cites | Stock options cites | Chinese questions answered in Chinese |
  |---|---|---|---|
  | (unchanged) "say so plainly." | 6 of 6 | 0 of 6 | 6 of 6 (parental leave cites 1 of 3) |
  | "reply only that it does not, in one or two sentences with no [ref:N] marker." | 3 of 5 | 0 of 5 | not run |
  | "your whole reply is one sentence saying so." (rule 3 starts "When it does,") | 3 of 5 | 0 of 5 | not run |
  | "your whole reply is this one sentence, in the user's language: "The knowledge base does not cover \<the topic asked about\>."" | 0 of 5 | 0 of 5 | 0 of 6 |
  | "...one sentence, in the user's language, that means: "..."" | 0 of 5 | 0 of 5 | 0 of 5 (a sixth turn hit the deadline, see #4) |
  | "...the sentence "...", translated into the language of the user's question." | 0 of 5 | 0 of 5 | 0 of 6 |

  When the model writes the refusal itself, it adds what the documents do cover ("The
  available information covers annual leave, sick leave, and personal leave") and cites
  that. A fixed sentence stops this, and every reply takes the same shape, but the model
  copies it in English. With the fixed sentence the full set still passed: all 22
  covered questions answered and cited the expected source, none was refused, and a
  covered question asked in Chinese was answered in Chinese 3 of 3.
- **Tried on `gpt-4.1-mini` (2026-11-29, the local default model; same embeddings):**

  | Rule 2 | English: parental leave / stock options cite | Chinese: parental leave / stock options cite | Reply in the user's language |
  |---|---|---|---|
  | (unchanged) | 4 of 5 / 0 of 5 | 2 of 3 / 0 of 3 | 16 of 16 |
  | "...one sentence, in the user's language, that means: "..."" | 1 of 6 / 0 of 6 | 1 of 8 / 0 of 8 | 28 of 28 |
  | "...the sentence "...", translated into the language of the user's question." | 1 of 5 / 0 of 5 | 0 of 5 / 0 of 5 | 19 of 20 (one half English) |

  The problem is not specific to the small model: unchanged, the hosted model cites under
  6 of 16 refusals, and once lists every leave rule in answer to the Chinese question.
  With the "that means" wording that falls to 2 of 28, every reply is in the user's
  language, and the full set still passes (22 of 22 covered questions answered with the
  expected source). The two that still cite are parental leave: the model again adds
  the leave types the handbook does cover. On qwen3:8b the same wording stops the
  citations but answers Chinese questions in English (5 of 5).
- **Status:** improved, still open. Rule 2 now uses the "that means" wording. Parental
  leave still cites in about 1 of 7 refusals, and the production model on AWS has not
  been tested.

## #2 The judge scores the question's parts instead of the facts, and the run stops

- **Input:** "How do I get an invoice, and how long do I have to ask for one?"
  (`faq-invoice`), one expected fact.
- **Output:** the answer is correct. The judge returns `{"supported": [true, true]}`,
  one verdict per part of the question, 3 times out of 3 at temperature 0.
- **What is wrong:** `parse_verdict` (`evals/src/kb_evals/answers.py:25`) rejects the
  count with `ValueError`, nothing in `evaluate_answers`
  (`evals/src/kb_evals/harness.py:150`) catches it, and the whole run ends with no
  report. The prompt's example, `[true, false]`, also shows two values.
- **Also seen:** in the 2026-11-28 full run, `faq-invoice` was judged correctly and
  `faq-data-region` failed the same way (`judge must return 1 booleans`) on a correct
  two-sentence answer to a one-fact question. The miscount depends on the answer, not on
  one question.
- **Fix:** the judge's message ends "Facts (reply with exactly N booleans)", the system
  prompt says to judge the numbered facts rather than the parts of the question, and its
  example no longer shows two values. A verdict that still cannot be used raises
  `JudgeError`; `evaluate_answers` records it on that answer, the report shows "judge
  failed: …" in its row and counts `judge_failures`, and fact recall and refusal leave
  that answer out.
- **Verified (2026-11-29, qwen3:8b judge):** the saved `faq-invoice` and
  `faq-data-region` answers that failed before, judged 5 times each, returned one
  boolean every time. `evals/tests` covers a judge failure in the middle of a run.
- **Status:** fixed.

## #3 The judge spends its token budget thinking and returns nothing

- **Input:** "What information must an escalation include?"
  (`support-escalation-contents`), one fact listing six items.
- **Output:** the answer is correct and lists all six. The judge stops at
  `finish_reason=length` after 512 tokens with empty content, 3 times out of 3.
- **What is wrong:** `max_tokens=512` (`evals/src/kb_evals/answers.py:60`) is too small
  for a reasoning model checking six items. With `JUDGE_MODEL` unset, the model being
  evaluated also judges itself.
- **Also seen:** in the 2026-11-28 full run the answer was one sentence and the judge
  returned a verdict, so whether the budget runs out depends on the answer being judged.
- **Fix:** the judge's budget is 4096 tokens, and a reply that stops at
  `finish_reason=length` is reported as "judge reply was cut off at its 4096-token
  limit" instead of as a missing verdict. The report title names the judge model, so a
  run where the model judges itself is visible.
- **Verified (2026-11-29, qwen3:8b judge):** the saved answer that failed before, judged
  5 times, returned a verdict every time, in about 9 s each. The count change from #2
  also applies to this call, and which of the two changes made the difference was not
  measured. Using a judge other than the evaluated model is still a choice made with
  `JUDGE_MODEL`.
- **Status:** fixed.

## #4 A turn ran into the 280-second deadline and returned nothing

- **Input:** "新入职的工程师能拿到多少股票期权？" (the stock options question in Chinese),
  with one of the rule 2 wordings tried for #1.
- **Output:** no answer after 279 s; the app logged `chat request failed after stream
  commit` with `TimeoutError`. The other 5 runs of the same question took 36 to 48 s.
- **What is wrong:** the user waits almost five minutes and gets nothing. Seen once in
  the 135 turns run on 2026-11-27 and 2026-11-28.
- **What happened:** Ollama's log shows the turn's second model call (after the search)
  ending 23 s in, after 141 generated tokens, with `cancel task`: the only cancelled task
  in the whole log, so Ollama saw the client go away. The app never saw the stream end:
  it would then have failed at once ("ended without a finish reason") or called the
  model again, and Ollama received no request for the next four minutes. The app sat in
  `async for chunk in stream` (`openai_chat.py`) until the turn deadline. Something
  between them broke the connection on one side only; Docker Desktop's proxy for
  `host.docker.internal` is the likely place, but its logs show nothing at that moment,
  so that is not proven.
- **Cause in the app:** nothing notices a stream that has gone quiet. The OpenAI SDK's
  read timeout defaults to 600 s, longer than the 280 s turn deadline. (On AWS, boto3's
  read timeout is 60 s.)
- **Fix:** once a stream has sent its first chunk, `OpenAIChat` allows 60 s without data
  (`STREAM_IDLE_SECONDS`) before failing the call as a model stream error. The wait for
  the first chunk, while the server reads the prompt, stays with the turn deadline;
  qwen3's thinking streams as `reasoning` chunks, so a thinking model is not mistaken for
  a dead one (one question: 1,037 chunks, no gap after the first over 7 s).
- **Verified (2026-11-29):** a proxy in front of Ollama that, after ~2.9 KB of a streamed
  answer, closes its Ollama side and sends the app nothing reproduces the failure: with
  the old code the turn waited for its deadline (149 s of 150 s, `TimeoutError`, Ollama
  logs `cancel task`); with the fix it ended at 62 s with "The model response stream
  ended unexpectedly. Please try again." Tests cover a stream that stalls mid-answer and
  a first chunk that is slow to arrive.
- **Status:** fixed in the app. What broke the connection is still unknown.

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
