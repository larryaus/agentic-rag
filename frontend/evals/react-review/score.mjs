import schema from './review.schema.json' with { type: 'json' };

const findingSchema = schema.properties.findings.items;
const { required, properties: { ruleId, severity } } = findingSchema;
export const reviewRuleIds = ruleId.enum;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// A rule earns at most one true positive. Unknown and repeated rules count as false positives.
export function gradeCase(testCase, response) {
  if (!isObject(response) || !Array.isArray(response.findings) || Object.keys(response).length !== 1) {
    throw new Error('Review result must be an object with a findings array');
  }
  const expected = new Set(testCase.expectedRuleIds);
  const predicted = response.findings.map((finding) => {
    if (!isObject(finding) || Object.keys(finding).length !== required.length ||
        !required.every(field => hasText(finding[field])) || !severity.enum.includes(finding.severity)) {
      throw new Error('Every finding requires a rule ID, valid severity, explanation, and suggested fix');
    }
    return finding.ruleId;
  });
  const matched = new Set();
  const falsePositiveRuleIds = [];
  for (const id of predicted) {
    if (expected.has(id) && !matched.has(id)) {
      matched.add(id);
    } else {
      falsePositiveRuleIds.push(id);
    }
  }
  const missedRuleIds = [...expected].filter(id => !matched.has(id));
  const fp = falsePositiveRuleIds.length;
  const fn = missedRuleIds.length;
  return {
    id: testCase.id,
    title: testCase.title,
    expected: [...expected],
    predicted,
    falsePositiveRuleIds,
    missedRuleIds,
    tp: matched.size,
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
    cleanCases: total.cleanCases + Number(grade.expected.length === 0),
    cleanCasesFlagged: total.cleanCasesFlagged + Number(grade.expected.length === 0 && grade.fp > 0),
  }), { tp: 0, fp: 0, fn: 0, passed: 0, cleanCases: 0, cleanCasesFlagged: 0 });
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
    if (!isObject(item) || !['id', 'title', 'file', 'context', 'code'].every(field => hasText(item[field])) ||
        ids.has(item.id) ||
        !Array.isArray(item.expectedRuleIds) ||
        !item.expectedRuleIds.every(id => reviewRuleIds.includes(id)) ||
        new Set(item.expectedRuleIds).size !== item.expectedRuleIds.length) {
      throw new Error('Invalid or duplicate review case ' + String(item?.id));
    }
    ids.add(item.id);
  }
  if (!cases.some((item) => item.expectedRuleIds.length === 0)) {
    throw new Error('Expected at least one negative control');
  }
  if (!cases.some((item) => item.expectedRuleIds.length > 0)) {
    throw new Error('Expected at least one case with a review finding');
  }
}
