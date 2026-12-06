import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recommendModel } from '../src/routing.ts';

const econ = { id: 'economy-example', tier: 'economy', approved: true, contextTokens: 4000, maxOutputTokens: 1000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 2000000 };
const advanced = { ...econ, id: 'advanced-example', tier: 'advanced', inputMicrosPerMillion: 3000000 };
const simple = { kind: 'documentation', complexity: 'low', inputTokens: 100, outputTokens: 50, catalog: [advanced, econ] };
test('chooses cheapest approved model meeting quality and capacity requirements', () => {
  const r = recommendModel(simple, 500);
  assert.deepEqual(r.recommendation, { id: 'economy-example', tier: 'economy', estimatedMicros: '200' });
  assert.equal(r.executionEnabled, false);
  const h = recommendModel({ ...simple, kind: 'architecture' }, 500);
  assert.equal(h.requiredTier, 'advanced'); assert.equal(h.recommendation?.id, 'advanced-example');
});
test('does not downgrade quality or exceed budget when no candidate qualifies', () => {
  const r = recommendModel({ ...simple, kind: 'independent-review' }, 200);
  assert.equal(r.recommendation, null); assert.equal(r.excluded.budget, 1); assert.equal(r.excluded.tier, 1);
  assert.equal(recommendModel({ ...simple, catalog: [{ ...econ, approved: false }] }, 1000).recommendation, null);
  assert.equal(recommendModel({ ...simple, outputTokens: 2000 }, 100000).recommendation, null);
});
test('rejects duplicate entries and invalid metadata and rounds estimated cost upward', () => {
  assert.throws(() => recommendModel({ ...simple, catalog: [econ,econ] }, 500));
  assert.throws(() => recommendModel({ ...simple, complexity: 'unknown' }, 500));
  assert.throws(() => recommendModel({ ...simple, complexity: ['low'] }, 500));
  const r = recommendModel({ ...simple, catalog: [{ ...econ, inputMicrosPerMillion: 1, outputMicrosPerMillion: 1 }] }, 1);
  assert.equal(r.recommendation?.estimatedMicros, '1');
});
