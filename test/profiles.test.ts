import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profilePlan } from '../src/profiles.ts';
import { evaluateGates, readyTasks } from '../src/planning.ts';
import { RunStore } from '../src/core.ts';

const input = { requirements: [{ id: 'R1', description: 'Display a title', mandatory: true }], tasks: [{ id: 'T1', description: 'Implement title', requirements: ['R1'], dependsOn: [] }] };
test('profiles preserve existing requirements and add mandatory checks', () => {
  for (const profile of ['web', 'api', 'cli']) {
    const plan = profilePlan(profile, input);
    assert.equal(plan.requirements.length, 7);
    assert.equal(plan.requirements[0].id, 'R1');
    assert.ok(plan.requirements.every(r => r.mandatory));
    assert.deepEqual(readyTasks(plan, []).map(t => t.id), ['T1']);
    assert.equal(readyTasks(plan, ['T1']).length, 6);
  }
  assert.throws(() => profilePlan('unknown', input));
  assert.throws(() => profilePlan('web', { ...input, tasks: [{ ...input.tasks[0], id: 'QG_build' }] }));
});
test('missing profile evidence blocks completion eligibility', () => {
  const plan = profilePlan('web', input), revision = 'a'.repeat(40);
  const e = { requirementId: 'R1', revision, planFingerprint: plan.fingerprint, result: 'pass', artifactDigest: 'b'.repeat(64) };
  assert.equal(evaluateGates(plan, revision, [e]).passed, false);
  assert.equal(evaluateGates(plan, revision, [e]).missing.length, 6);
  assert.equal(evaluateGates(plan, revision, plan.requirements.map(r => ({ ...e, requirementId: r.id }))).passed, true);
});
test('profile-expanded plan is persisted with immutable fingerprint', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create({ maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 });
    const plan = s.attachProfilePlan(id, 'api', input);
    assert.equal(s.plan(id).fingerprint, plan.fingerprint);
    assert.ok(s.plan(id).requirements.some(r => r.id === 'QG_contract'));
    assert.throws(() => s.attachProfilePlan(id, 'cli', input));
  } finally { s.close(); }
});
