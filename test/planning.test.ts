import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePlan, readyTasks, evaluateGates } from '../src/planning.ts';

const input = () => ({ requirements: [{ id: 'R1', description: 'Display a title', mandatory: true }, { id: 'R2', description: 'Optional subtitle', mandatory: false }], tasks: [{ id: 'T2', description: 'Document the title', requirements: ['R1'], dependsOn: ['T1'] }, { id: 'T1', description: 'Implement title', requirements: ['R1'], dependsOn: [] }] });
const revision = 'a'.repeat(40);

test('validates and sorts task dependency graph', () => {
  const p = validatePlan(input());
  assert.deepEqual(p.tasks.map(t => t.id), ['T1','T2']);
  assert.deepEqual(readyTasks(p, []).map(t => t.id), ['T1']);
  assert.deepEqual(readyTasks(p, ['T1']).map(t => t.id), ['T2']);
  assert.throws(() => readyTasks(p, ['T2']));
  assert.throws(() => readyTasks(p, ['unknown']));
});
test('rejects unknown dependencies, cycles and uncovered requirements', () => {
  const a = input(); a.tasks[0].dependsOn = ['unknown']; assert.throws(() => validatePlan(a));
  const b = input(); b.tasks[1].dependsOn = ['T2']; assert.throws(() => validatePlan(b));
  const c = input(); c.tasks.forEach(t => t.requirements = ['R2']); assert.throws(() => validatePlan(c));
  const d = input(); d.tasks[0].id = 'T1'; assert.throws(() => validatePlan(d));
});
test('requires valid, current and unambiguous evidence', () => {
  const p = validatePlan(input());
  const e = { requirementId: 'R1', revision, planFingerprint: p.fingerprint, artifactDigest: 'b'.repeat(64), result: 'pass' };
  assert.equal(evaluateGates(p, revision, []).passed, false);
  assert.deepEqual(evaluateGates(p, revision, []).missing, ['R1']);
  assert.equal(evaluateGates(p, revision, [e]).passed, true);
  assert.equal(evaluateGates(p, revision, [{ ...e, result: 'fail' }]).passed, false);
  assert.equal(evaluateGates(p, revision, [{ ...e, revision: 'c'.repeat(40) }]).stale, 1);
  assert.equal(evaluateGates(p, revision, [e,e]).invalid, 1);
  assert.equal(evaluateGates(p, revision, [{ ...e, artifactDigest: 'fake' }]).passed, false);
  const changed = input(); changed.requirements[0].description = 'Updated title';
  assert.equal(evaluateGates(validatePlan(changed), revision, [e]).passed, false);
});
