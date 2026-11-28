import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

import { gradeCase, summarize, validateCases } from './score.mjs';

const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const cleanCase = cases.find(item => item.id === 'E10');

function review(...ruleIds) {
  return {
    findings: ruleIds.map(ruleId => ({
      ruleId,
      severity: 'medium',
      explanation: 'The current behavior fails under the conditions in the review.',
      suggestedFix: 'Update the implementation to handle those conditions.',
    })),
  };
}

// Fixed predictions for replaying the scorer. The expected labels live in cases.json.
const replay = {
  E01: review('react/missing-effect-dependency'),
  E02: review('react/stale-closure'),
  E03: review('typescript/unsafe-any'),
  E04: review('api/unhandled-error'),
  E05: review('react/unstable-effect-dependency'),
  E06: review('async/stale-response'),
  E07: review('a11y/missing-label'),
  E08: review('tests/missing-branch-coverage'),
  E09: review('security/unsanitized-html'),
  E10: review(),
};

test.each(cases)('$id $title', (item) => {
  const grade = gradeCase(item, replay[item.id]);
  expect(grade).toMatchObject({
    passed: true,
    falsePositiveRuleIds: [],
    missedRuleIds: [],
  });
});

test('validates all ten cases and requires both positive and clean cases', () => {
  expect(() => validateCases(cases)).not.toThrow();
  expect(() => validateCases(cases.slice(1))).toThrow(/exactly 10/);
  expect(() => validateCases([...cases.slice(1), cases[1]])).toThrow(/duplicate/);
  expect(() => validateCases(cases.map(item => ({
    ...item, expectedRuleIds: ['react/stale-closure'],
  })))).toThrow(/negative control/);
});

test('rejects missing prompt fields and labels outside the review schema', () => {
  expect(() => validateCases([
    { ...cases[0], title: '' }, ...cases.slice(1),
  ])).toThrow(/E01/);
  expect(() => validateCases([
    { ...cases[0], expectedRuleIds: ['react/unknown'] }, ...cases.slice(1),
  ])).toThrow(/E01/);
});

test('identifies missed and unrelated rules separately', () => {
  expect(gradeCase(cases[0], review('api/unhandled-error'))).toMatchObject({
    tp: 0,
    fp: 1,
    fn: 1,
    passed: false,
    falsePositiveRuleIds: ['api/unhandled-error'],
    missedRuleIds: ['react/missing-effect-dependency'],
  });
});

test('credits the first matching finding and counts duplicates as false positives', () => {
  const rule = 'react/missing-effect-dependency';
  expect(gradeCase(cases[0], review(rule, rule))).toMatchObject({
    tp: 1,
    fp: 1,
    fn: 0,
    passed: false,
    falsePositiveRuleIds: [rule],
    missedRuleIds: [],
  });
});

test('counts every finding on a clean case as a false positive', () => {
  expect(gradeCase(cleanCase, review('react/stale-closure', 'react/unknown'))).toMatchObject({
    tp: 0,
    fp: 2,
    fn: 0,
    passed: false,
    falsePositiveRuleIds: ['react/stale-closure', 'react/unknown'],
  });
});

test.each([
  undefined,
  null,
  { findings: null },
  { findings: [], summary: 'Looks good' },
  { findings: [null] },
  { findings: [{ ruleId: 'react/stale-closure' }] },
  { findings: [{ ...review('react/stale-closure').findings[0], explanation: '' }] },
])('rejects malformed review output (%j)', (response) => {
  expect(() => gradeCase(cleanCase, response)).toThrow();
});

test('calculates micro precision and recall across findings and tracks flagged clean cases', () => {
  const grades = [
    gradeCase(cases[0], replay.E01),
    gradeCase(cases[1], review('api/unhandled-error')),
    gradeCase(cleanCase, review('react/stale-closure')),
  ];
  expect(summarize(grades)).toEqual({
    tp: 1,
    fp: 2,
    fn: 1,
    passed: 1,
    total: 3,
    precision: 1 / 3,
    recall: 1 / 2,
    cleanCases: 1,
    cleanCasesFlagged: 1,
  });
});

test('uses one for an empty denominator while still counting missed issues', () => {
  expect(summarize([gradeCase(cleanCase, review())])).toMatchObject({
    precision: 1,
    recall: 1,
    cleanCasesFlagged: 0,
  });
  expect(summarize([gradeCase(cases[0], review())])).toMatchObject({
    precision: 1,
    recall: 0,
    fn: 1,
  });
});
