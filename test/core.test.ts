import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore, validateLimits, permits } from '../src/core.ts';
import { reviewer, artifact, taskEvidence } from './fixtures.ts';

const limits = { maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 };
test('strict runtime validation', () => {
  assert.deepEqual(validateLimits(limits), limits);
  for (const input of [null, {}, { ...limits, extra: true }, { ...limits, maxAttempts: -1 }, { ...limits, maxCostMicros: Infinity }]) assert.throws(() => validateLimits(input));
});
test('default-deny capability decisions', () => {
  assert.equal(permits([], 'read-project'), false);
  assert.equal(permits(['read-project'], 'read-project'), true);
  assert.equal(permits(['*'], 'write-project'), false);
  assert.equal(permits(['release-production'], 'release-production'), false);
});
test('budget reservations, transitions and terminal state', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create(limits);
    s.attachPlan(id, { requirements: [{ id: 'R1', description: 'Title', mandatory: true }], tasks: [{ id: 'T1', description: 'Title', requirements: ['R1'], dependsOn: [] }] });
    const rkey = reviewer(); s.pinReviewer(id, rkey.pem);
    assert.throws(() => s.reserve(id, 1));
    assert.throws(() => s.transition(id, 'completed'));
    s.transition(id, 'active');
    const r = s.reserve(id, 70);
    assert.throws(() => s.reserve(id, 31));
    assert.throws(() => s.settle(r, 71));
    s.settle(r, 40);
    assert.throws(() => s.settle(r, 40));
    const r2 = s.reserve(id, 60);
    assert.throws(() => s.reserve(id, 1));
    s.updateTask(id, 'T1', 'start'); s.updateTask(id, 'T1', 'complete', taskEvidence);
    s.transition(id, 'review');
    assert.throws(() => s.transition(id, 'completed'));
    s.settle(r2, 50);
    assert.throws(() => s.transition(id, 'completed'), /Passing review/);
    const revision = 'a'.repeat(40);
    s.recordReview(id, rkey.signBody({ ...s.reviewChallenge(id), revision, artifacts: [artifact()] }));
    s.transition(id, 'completed');
    assert.equal(s.read(id).spent, 90);
    assert.equal(s.read(id).reserved, 0);
    assert.throws(() => s.transition(id, 'active'));
  } finally { s.close(); }
});
test('checkpoint persists across reopen with outstanding reservation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-test-'));
  try {
    const file = join(dir, 'run.db');
    const a = new RunStore(file), id = a.create(limits);
    a.attachPlan(id, { requirements: [{ id: 'R1', description: 'Title', mandatory: true }], tasks: [{ id: 'T1', description: 'Title', requirements: ['R1'], dependsOn: [] }] });
    a.pinReviewer(id, reviewer().pem);
    a.transition(id, 'active'); const r = a.reserve(id, 60); a.close();
    const b = new RunStore(file);
    try { assert.equal(b.read(id).reserved, 60); b.settle(r, 20); assert.equal(b.read(id).spent, 20); assert.equal(b.events(id).length, 6); }
    finally { b.close(); }
  } finally { rmSync(dir, { recursive: true }); }
});
test('review invalidated on return to active; missing or failing evidence blocks completion', () => {
  const s = new RunStore(':memory:');
  try {
    const run = s.create(limits);
    assert.throws(() => s.transition(run, 'active'), /No attached plan/);
    s.attachPlan(run, { requirements: [{ id: 'R1', description: 'Title', mandatory: true }], tasks: [{ id: 'T1', description: 'Title', requirements: ['R1'], dependsOn: [] }] });
    assert.throws(() => s.transition(run, 'active'), /Reviewer key required/);
    const rkey = reviewer(); s.pinReviewer(run, rkey.pem);
    assert.throws(() => s.pinReviewer(run, reviewer().pem));
    s.transition(run, 'active'); s.updateTask(run, 'T1', 'start'); s.updateTask(run, 'T1', 'complete', taskEvidence); s.transition(run, 'review');
    const rev = 'a'.repeat(40);
    const body = () => ({ ...s.reviewChallenge(run), revision: rev, artifacts: [artifact()] });
    s.recordReview(run, rkey.signBody({ ...body(), artifacts: [artifact('fail')] }));
    assert.throws(() => s.transition(run, 'completed'));
    const signed = rkey.signBody(body());
    assert.throws(() => s.recordReview(run, { ...signed, payload: signed.payload + ' ' }), /signature/);
    assert.throws(() => s.recordReview(run, reviewer().signBody(body())), /signature/);
    assert.throws(() => s.recordReview(run, rkey.signBody({ ...body(), artifacts: [{ ...artifact(), artifactDigest: 'a'.repeat(64) }] })), /digest/);
    s.recordReview(run, signed);
    s.transition(run, 'active'); s.updateTask(run, 'T1', 'start'); s.updateTask(run, 'T1', 'complete', taskEvidence); s.transition(run, 'review');
    assert.throws(() => s.transition(run, 'completed'));
    assert.throws(() => s.recordReview(run, signed), /current run/);
    s.recordReview(run, rkey.signBody(body())); s.transition(run, 'completed');
    assert.equal(s.read(run).status, 'completed');
  } finally { s.close(); }
});
