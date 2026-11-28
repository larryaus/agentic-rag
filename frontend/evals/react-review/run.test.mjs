import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';

const exec = promisify(execFile);
const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));
const baselineText = 'Baseline review guidance.\n';
const candidateText = 'Candidate review guidance.\n';
let directory;
let resultsDir;
let requestLog;
let baselineFile;
let candidateFile;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'react-review-test-'));
  resultsDir = join(directory, 'results');
  requestLog = join(directory, 'requests.jsonl');
  baselineFile = join(directory, 'baseline', 'SKILL.md');
  candidateFile = join(directory, 'new guidance', 'SKILL.md');

  await mkdir(join(directory, 'baseline'));
  await mkdir(join(directory, 'new guidance'));
  await writeFile(baselineFile, baselineText);
  await writeFile(candidateFile, candidateText);

  await writeFile(join(directory, 'codex'), [
    '#!/usr/bin/env node',
    "const { appendFileSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');",
    'const args = process.argv.slice(2);',
    'const prompt = readFileSync(0, "utf8");',
    'const files = readdirSync(process.cwd());',
    'appendFileSync(process.env.REACT_REVIEW_REQUEST_LOG, JSON.stringify({ args, prompt, files }) + "\\n");',
    'const ruleId = prompt.includes("Candidate review guidance.")',
    '  ? "react/missing-effect-dependency" : "api/unhandled-error";',
    'const findings = [{ ruleId, severity: "medium", explanation: "Example issue", suggestedFix: "Example fix" }];',
    'const output = process.env.REACT_REVIEW_BAD_JSON ? "invalid JSON" : JSON.stringify({ findings });',
    'writeFileSync(args[args.indexOf("--output-last-message") + 1], output);',
    '',
  ].join('\n'), { mode: 0o755 });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function run(...args) {
  return exec(process.execPath, [
    runner, '--case', 'E01', '--results-dir', resultsDir, ...args,
  ], {
    env: {
      ...process.env,
      PATH: [directory, process.env.PATH].join(delimiter),
      REACT_REVIEW_REQUEST_LOG: requestLog,
    },
  });
}

async function readReport(stdout) {
  const path = stdout.match(/^Results saved to (.+)$/m)?.[1];
  expect(path).toBeDefined();
  return JSON.parse(await readFile(path, 'utf8'));
}

test('runs the same case on two SKILL.md versions and reports candidate minus baseline', async () => {
  const { stdout } = await run('--compare', baselineFile, '--skill', candidateFile);
  const report = await readReport(stdout);

  expect(report).toMatchObject({
    baseline: {
      skill: { sha256: createHash('sha256').update(baselineText).digest('hex') },
      tp: 0,
      precision: 0,
      recall: 0,
      cases: [{ id: 'E01', falsePositiveRuleIds: ['api/unhandled-error'] }],
    },
    candidate: {
      skill: { sha256: createHash('sha256').update(candidateText).digest('hex') },
      tp: 1,
      precision: 1,
      recall: 1,
      cases: [{ id: 'E01', passed: true }],
    },
    delta: { precision: 1, recall: 1, tp: 1, fp: -1, fn: -1, passed: 1 },
  });

  const requests = (await readFile(requestLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  expect(requests).toHaveLength(2);
  expect(requests[0].prompt).toContain(baselineText);
  expect(requests[1].prompt).toContain(candidateText);
  expect(requests[0].prompt.replace(baselineText, candidateText)).toBe(requests[1].prompt);
  for (const request of requests) {
    expect(request.prompt).not.toMatch(/expectedRuleIds|Missing useEffect dependency/);
    expect(request.files).toEqual([]);
    expect(request.args).toEqual(expect.arrayContaining(['--sandbox', 'read-only', '--skip-git-repo-check']));
    expect(request.args[request.args.indexOf('--model') + 1]).toBe(report.model);
    expect(request.args).toContain('model_reasoning_effort=' + report.effort);
  }
});

test('validates both skill paths in check-only mode without starting Codex', async () => {
  await expect(run('--check-only', '--compare', baselineFile, '--skill', candidateFile))
    .resolves.toMatchObject({ stdout: expect.stringContaining('Validated 1 case') });
  await expect(run('--check-only', '--compare', join(directory, 'missing', 'SKILL.md')))
    .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('SKILL.md') });
  await expect(readFile(requestLog)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readdir(resultsDir)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('writes the report and exits nonzero when the candidate misses a finding', async () => {
  const failure = await run('--compare', candidateFile, '--skill', 'off').catch(error => error);
  expect(failure.code).toBe(1);
  const report = await readReport(failure.stdout);
  expect(report.candidate).toMatchObject({ passed: 0, fn: 1, fp: 1 });
});

test('fails the run on malformed agent output and leaves no incomplete report', async () => {
  await expect(exec(process.execPath, [
    runner, '--case', 'E01', '--results-dir', resultsDir, '--skill', 'off',
  ], {
    env: {
      ...process.env,
      PATH: [directory, process.env.PATH].join(delimiter),
      REACT_REVIEW_REQUEST_LOG: requestLog,
      REACT_REVIEW_BAD_JSON: '1',
    },
  })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('E01') });
  await expect(readdir(resultsDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
