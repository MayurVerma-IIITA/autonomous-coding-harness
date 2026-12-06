import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunStore } from '../src/core.ts';
import { compareBenchmark, validateUsage } from '../src/usage.ts';
import { reviewer } from './fixtures.ts';

const usage = { provider: 'example', model: 'example-model', inputTokens: 100, cachedInputTokens: 25, outputTokens: 50, actualMicros: 12 };
test('usage validation rejects unreported or inconsistent token counts', () => {
  assert.deepEqual(validateUsage(usage), usage);
  assert.throws(() => validateUsage({ ...usage, cachedInputTokens: 101 }));
  assert.throws(() => validateUsage({ ...usage, actualMicros: -1 }));
  assert.throws(() => validateUsage({ ...usage, outputTokens: 1.5 }));
});
test('usage settlement is atomic, bounded and never double-counted', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create({ maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 });
    s.attachPlan(id, { requirements: [{ id: 'R1', description: 'Show title', mandatory: true }], tasks: [{ id: 'T1', description: 'Show title', requirements: ['R1'], dependsOn: [] }] });
    s.pinReviewer(id, reviewer().pem); s.transition(id, 'active');
    const r = s.reserve(id, 20);
    assert.throws(() => s.settleUsage(r, { ...usage, actualMicros: 21 }));
    assert.equal(s.usageSummary(id).reportedRecords, 0);
    assert.equal(s.usageSummary(id).reservedMicros, 20);
    const result = s.settleUsage(r, usage);
    assert.equal(result.inputTokens, '100'); assert.equal(result.cachedInputTokens, '25');
    assert.equal(result.reportedCostMicros, '12'); assert.equal(result.totalSpentMicros, 12);
    assert.throws(() => s.settleUsage(r, usage));
    s.settle(s.reserve(id, 10), 3);
    assert.equal(s.usageSummary(id).unreportedSettlements, 1);
    assert.equal(s.usageSummary(id).totalSpentMicros, 15);
  } finally { s.close(); }
});
test('benchmark preserves failed pairs and requires twenty quality-matched successes', () => {
  const pairs = Array.from({ length: 20 }, (_, i) => ({ taskId: `T${i}`, criteriaFingerprint: 'a'.repeat(64), baseline: { passed: true, costMicros: 100 }, optimized: { passed: true, costMicros: 70 } }));
  const good = compareBenchmark({ currency: 'USD', pairs });
  assert.equal(good.medianSavingsPercent, 30); assert.equal(good.targetMet, true);
  assert.equal(compareBenchmark({ currency: 'USD', pairs: pairs.slice(0, 10) }).targetMet, false);
  pairs[0].optimized.passed = false;
  const bad = compareBenchmark({ currency: 'USD', pairs });
  assert.equal(bad.regressions, 1); assert.equal(bad.targetMet, false); assert.equal(bad.optimizedCostMicros, '1400');
  assert.throws(() => compareBenchmark({ currency: 'USD', pairs: [pairs[0], pairs[0]] }));
});
