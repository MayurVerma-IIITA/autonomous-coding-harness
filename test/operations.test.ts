import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunStore } from '../src/core.ts';
import { reviewer, artifact, taskEvidence } from './fixtures.ts';

const limits = { maxCostMicros: 100, maxAttempts: 1, maxDurationMs: 60000 };
const plan = { requirements: [{ id: 'R1', description: 'Show title', mandatory: true }], tasks: [{ id: 'T1', description: 'Show title', requirements: ['R1'], dependsOn: [] }] };
test('operations report works before a plan and detects active budget and task blockers', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create(limits);
    assert.equal(s.operationsReport(id).tasks, null);
    s.attachPlan(id, plan); s.pinReviewer(id, reviewer().pem); s.transition(id, 'active');
    s.updateTask(id, 'T1', 'start'); s.updateTask(id, 'T1', 'block');
    const res = s.reserve(id, 100), eventCount = s.events(id).length;
    const r = s.operationsReport(id, s.read(id).created + limits.maxDurationMs);
    assert.equal(r.budget.remainingMicros, 0); assert.equal(r.tasks?.counts.blocked, 1);
    for (const flag of ['deadline-exceeded','budget-exhausted','reservation-attempt-limit','outstanding-reservations','tasks-blocked','task-attempt-limit']) assert.ok(r.alerts.includes(flag));
    assert.equal(s.events(id).length, eventCount); assert.equal(r.executionEnabled, false);
    assert.equal(r.eventCounts.reduce((n,e) => n+e.count, 0), eventCount);
    s.settle(res, 5); assert.ok(s.operationsReport(id).alerts.includes('usage-unreported'));
  } finally { s.close(); }
});
test('operations report distinguishes failed review and terminal status without exposing raw evidence', () => {
  const s = new RunStore(':memory:');
  try {
    const id = s.create(limits), key = reviewer();
    s.attachPlan(id, plan); s.pinReviewer(id, key.pem); s.transition(id, 'active');
    s.updateTask(id, 'T1', 'start'); s.updateTask(id, 'T1', 'complete', taskEvidence); s.transition(id, 'review');
    assert.equal(s.operationsReport(id).reviewState, 'pending');
    s.recordReview(id, key.signBody({ ...s.reviewChallenge(id), revision: 'a'.repeat(40), artifacts: [artifact('fail')] }));
    assert.ok(s.operationsReport(id).alerts.includes('review-failed'));
    s.transition(id, 'blocked');
    const report = s.operationsReport(id, s.read(id).created + 1000000);
    assert.equal(report.terminal, true); assert.ok(report.alerts.includes('run-blocked'));
    assert.ok(!JSON.stringify(report).includes(artifact().artifactBase64));
    assert.ok(!report.alerts.includes('deadline-exceeded'));
  } finally { s.close(); }
});
