# React and TypeScript code review evals

The corpus contains ten snippets covering React hooks, TypeScript safety, API handling,
accessibility, test coverage, and a clean interval with cleanup. Each agent review
receives the snippet and its context. The grader reads the expected rule IDs separately.

## Run the offline checks

From the repository root with Node.js 24 and dependencies installed:

```sh
npm run test:react-review
npm run eval:react-review -- --check-only
```

The Vitest tests replay fixed findings for all ten cases and exercise the comparison
command with a stand-in for Codex. They run in the regular CI verification on pull
requests and in the Evals workflow on its weekly schedule and by manual dispatch.

## Compare two versions of SKILL.md

With a signed-in Codex CLI on `PATH`, run the checked-in baseline against the current
`skill/SKILL.md` across all ten cases:

```sh
npm run eval:react-review -- \
  --compare frontend/evals/react-review/skill/baseline/SKILL.md
```

Use `--skill path/to/SKILL.md` to choose a different candidate, or `--compare off` to
omit the eval’s SKILL.md guidance from the baseline. Omit `--compare` to run only the
candidate. Use `--case E01` to select one case. Both versions use the same cases,
output schema, local Codex settings, model, and reasoning effort. Set `--model` or
`--effort` to override the defaults.

The runner saves `results/run-*/summary.json` with each skill's SHA-256, per-case
grades and findings, and aggregate changes from baseline to candidate. It writes
the report before exiting with status 1 if any candidate case has a false positive
or missed finding. Use `--results-dir` to choose where reports are saved.

## How scoring works

The first prediction of an expected rule earns one true positive. Unmatched and
repeated predictions are false positives, including every prediction on the clean
case. Unmatched expected rules are false negatives. Precision and recall use the
total finding counts across cases, and a metric with a zero denominator is set to 1.
A case passes when it has zero false positives and zero false negatives.

Codex produces live findings, which can vary between runs. Scoring is deterministic
for identical findings. The report preserves each explanation and suggested fix for
inspection. The grade measures detection by rule ID.
