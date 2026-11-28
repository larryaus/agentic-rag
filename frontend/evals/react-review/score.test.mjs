import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { gradeCase, summarize, validateCases } from './score.mjs';

const cases = JSON.parse(readFileSync(
  fileURLToPath(new URL('./cases.json', import.meta.url)), 'utf8'
));

test('eval set contains 10 unique cases including a negative control', () => {
  assert.doesNotThrow(() => validateCases(cases));
  assert.equal(cases.filter(item => item.expectedRuleIds.length === 0).length, 1);
});

test('perfect review finds the expected issue', () => {
  const grade = gradeCase(cases[0], { findings: [
    { ruleId: 'react/missing-effect-dependency' },
  ] });
  assert.deepEqual([grade.tp, grade.fp, grade.fn, grade.passed], [1, 0, 0, true]);
});

test('missed issues and unrelated findings are scored separately', () => {
  const grade = gradeCase(cases[0], { findings: [
    { ruleId: 'api/unhandled-error' },
  ] });
  assert.deepEqual([grade.tp, grade.fp, grade.fn], [0, 1, 1]);
  assert.equal(grade.passed, false);
});

test('duplicate findings count as false positives', () => {
  const grade = gradeCase(cases[0], { findings: [
    { ruleId: 'react/missing-effect-dependency' },
    { ruleId: 'react/missing-effect-dependency' },
  ] });
  assert.deepEqual([grade.tp, grade.fp, grade.fn], [1, 1, 0]);
});

test('negative-control reviews must report no issues', () => {
  const control = cases.find(item => item.id === 'E10');
  assert.ok(control);
  assert.equal(gradeCase(control, { findings: [] }).passed, true);
  assert.equal(gradeCase(control, { findings: [
    { ruleId: 'react/stale-closure' },
  ] }).passed, false);
});

test('micro precision and recall use finding counts', () => {
  const grades = [
    gradeCase(cases[0], { findings: [
      { ruleId: 'react/missing-effect-dependency' },
    ] }),
    gradeCase(cases[1], { findings: [
      { ruleId: 'api/unhandled-error' },
    ] }),
  ];
  assert.deepEqual(summarize(grades), {
    tp: 1, fp: 1, fn: 1, passed: 1, total: 2,
    precision: 0.5, recall: 0.5,
  });
});
