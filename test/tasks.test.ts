import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/core.ts';
import { reviewer, taskEvidence } from './fixtures.ts';

const limits = { maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 };
const plan = { requirements: [{ id: 'R1', description: 'Display title', mandatory: true }], tasks: [
  { id: 'T1', description: 'Implement title', requirements: ['R1'], dependsOn: [] },
  { id: 'T2', description: 'Review title', requirements: ['R1'], dependsOn: ['T1'] },
  { id: 'T3', description: 'Document title', requirements: ['R1'], dependsOn: [] },
] };

test('task lifecycle enforces dependencies, single active task and review readiness', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create(limits); s.attachPlan(id, plan); s.pinReviewer(id, reviewer().pem);
    assert.throws(() => s.updateTask(id, 'T1', 'start'));
    s.transition(id, 'active');
    assert.deepEqual(s.taskProgress(id).ready, ['T1','T3']);
    assert.throws(() => s.updateTask(id, 'T2', 'start'));
    assert.throws(() => s.updateTask(id, 'T1', 'complete'));
    s.updateTask(id, 'T1', 'start');
    assert.throws(() => s.updateTask(id, 'T3', 'start'));
    s.updateTask(id, 'T1', 'block');
    assert.deepEqual(s.taskProgress(id).ready, ['T3']);
    assert.throws(() => s.transition(id, 'review'), /Unfinished tasks/);
    s.updateTask(id, 'T1', 'reopen'); s.updateTask(id, 'T1', 'start'); s.updateTask(id, 'T1', 'complete', taskEvidence);
    assert.equal(s.taskProgress(id).percentComplete, 33);
    assert.deepEqual(s.taskProgress(id).ready, ['T3','T2']);
    s.updateTask(id, 'T2', 'start'); s.updateTask(id, 'T2', 'complete', taskEvidence);
    s.updateTask(id, 'T3', 'start'); s.updateTask(id, 'T3', 'complete', taskEvidence);
    assert.equal(s.taskProgress(id).allCompleted, true);
    s.transition(id, 'review');
    assert.throws(() => s.updateTask(id, 'T1', 'reopen'));
    s.transition(id, 'active');
    assert.equal(s.taskProgress(id).percentComplete, 0);
    assert.ok(s.taskProgress(id).exhausted.includes('T1'));
    assert.equal(s.taskProgress(id).tasks.find(t => t.id === 'T1')?.evidence, null);
    assert.ok(s.events(id).some(e => e.kind === 'tasks-reset-for-review'));
  } finally { s.close(); }
});

test('task progress persists across restart and is isolated by run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-task-progress-'));
  try {
    const path = join(dir, 'state.db'), a = new RunStore(path);
    const id = a.create(limits), other = a.create(limits);
    for (const run of [id, other]) { a.attachPlan(run, plan); a.pinReviewer(run, reviewer().pem); a.transition(run, 'active'); }
    a.updateTask(id, 'T1', 'start'); a.updateTask(id, 'T1', 'complete', taskEvidence); a.close();
    const b = new RunStore(path);
    try {
      assert.equal(b.taskProgress(id).counts.completed, 1);
      assert.equal(b.taskProgress(id).tasks.find(t => t.id === 'T1')?.attempts, 1);
      assert.deepEqual(b.taskProgress(id).tasks.find(t => t.id === 'T1')?.evidence, { revision: taskEvidence.revision, artifactDigest: taskEvidence.artifactDigest });
      assert.equal(b.taskProgress(other).counts.completed, 0);
      assert.equal(b.events(id).filter(e => e.kind === 'task-transition').length, 2);
    } finally { b.close(); }
  } finally { rmSync(dir, { recursive: true }); }
});

test('retry ceiling and malformed evidence are enforced without changing task status', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create({ ...limits, maxAttempts: 1 }); s.attachPlan(id, plan); s.pinReviewer(id, reviewer().pem); s.transition(id, 'active');
    s.updateTask(id, 'T1', 'start');
    assert.throws(() => s.updateTask(id, 'T1', 'complete'), /evidence required/);
    assert.throws(() => s.updateTask(id, 'T1', 'complete', { ...taskEvidence, artifactDigest: 'bad' }), /Invalid task evidence/);
    assert.throws(() => s.updateTask(id, 'T1', 'complete', { ...taskEvidence, artifactDigest: 'a'.repeat(64) }), /digest mismatch/);
    assert.equal(s.taskProgress(id).counts['in-progress'], 1);
    s.updateTask(id, 'T1', 'block');
    assert.throws(() => s.updateTask(id, 'T1', 'reopen'));
    assert.deepEqual(s.taskProgress(id).exhausted, ['T1']);
    assert.throws(() => s.transition(id, 'review'));
  } finally { s.close(); }
});
