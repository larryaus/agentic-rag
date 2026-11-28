// Deterministic scorer: one expected finding per rule ID, with duplicate findings
// counted as false positives. The model is never given the expected answer.
export function gradeCase(testCase, response) {
  if (response === null || !Array.isArray(response.findings)) {
    throw new Error('Review result must contain a findings array');
  }
  const expected = new Set(testCase.expectedRuleIds);
  const predicted = response.findings.map((finding) => {
    if (typeof finding?.ruleId !== 'string') {
      throw new Error('Every finding requires a string ruleId');
    }
    return finding.ruleId;
  });
  const matched = new Set();
  let tp = 0;
  let fp = 0;
  for (const id of predicted) {
    if (expected.has(id) && !matched.has(id)) {
      matched.add(id);
      tp++;
    } else {
      fp++;
    }
  }
  const fn = expected.size - tp;
  return {
    id: testCase.id,
    title: testCase.title,
    expected: [...expected],
    predicted,
    tp,
    fp,
    fn,
    passed: fp === 0 && fn === 0,
  };
}

export function summarize(grades) {
  const counts = grades.reduce((total, grade) => ({
    tp: total.tp + grade.tp,
    fp: total.fp + grade.fp,
    fn: total.fn + grade.fn,
    passed: total.passed + (grade.passed ? 1 : 0),
  }), { tp: 0, fp: 0, fn: 0, passed: 0 });
  const precision = counts.tp + counts.fp === 0
    ? 1 : counts.tp / (counts.tp + counts.fp);
  const recall = counts.tp + counts.fn === 0
    ? 1 : counts.tp / (counts.tp + counts.fn);
  return { ...counts, total: grades.length, precision, recall };
}

export function validateCases(cases) {
  if (!Array.isArray(cases) || cases.length !== 10) {
    throw new Error('Expected exactly 10 review cases');
  }
  const ids = new Set();
  for (const item of cases) {
    if (typeof item.id !== 'string' || ids.has(item.id) ||
        typeof item.code !== 'string' || typeof item.context !== 'string' ||
        !Array.isArray(item.expectedRuleIds) ||
        new Set(item.expectedRuleIds).size !== item.expectedRuleIds.length) {
      throw new Error('Invalid or duplicate review case: ' + String(item.id));
    }
    ids.add(item.id);
  }
  if (!cases.some((item) => item.expectedRuleIds.length === 0)) {
    throw new Error('At least one negative-control case is required');
  }
}
