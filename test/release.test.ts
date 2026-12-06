import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunStore } from '../src/core.ts';
import { reviewer, artifact, taskEvidence } from './fixtures.ts';

const manifest = { revision: 'a'.repeat(40), artifactDigest: '1'.repeat(64), stagingDigest: '2'.repeat(64), rollbackDigest: '3'.repeat(64), monitoringDigest: '4'.repeat(64) };
function completeRun(s: RunStore) {
  const id = s.create({ maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 });
  const review = reviewer(), approver = reviewer();
  s.attachPlan(id, { requirements: [{ id: 'R1', description: 'Show title', mandatory: true }], tasks: [{ id: 'T1', description: 'Show title', requirements: ['R1'], dependsOn: [] }] });
  s.pinReviewer(id, review.pem);
  assert.throws(() => s.pinReleaseApprover(id, review.pem), /separate key/);
  s.pinReleaseApprover(id, approver.pem);
  assert.throws(() => s.registerRelease(id, manifest), /Completed run/);
  s.transition(id, 'active'); s.updateTask(id, 'T1', 'start'); s.updateTask(id, 'T1', 'complete', taskEvidence); s.transition(id, 'review');
  s.recordReview(id, review.signBody({ ...s.reviewChallenge(id), revision: manifest.revision, artifacts: [artifact()] }));
  s.transition(id, 'completed');
  return { id, review, approver };
}

test('release records require passing review, matching revision and separate approval', () => {
  const s = new RunStore(':memory:');
  try {
    const { id, review, approver } = completeRun(s);
    assert.throws(() => s.registerRelease(id, { ...manifest, revision: 'b'.repeat(40) }));
    const candidate = s.registerRelease(id, manifest);
    assert.equal(candidate.decision, null);
    assert.throws(() => s.registerRelease(id, manifest));
    const body = { purpose: 'release-review-v1', runId: id, candidateFingerprint: candidate.fingerprint, decision: 'approve' };
    assert.throws(() => s.recordReleaseApproval(id, review.signBody(body)), /signature/);
    assert.throws(() => s.recordReleaseApproval(id, approver.signBody({ ...body, candidateFingerprint: '0'.repeat(64) })), /bound/);
    const approved = s.recordReleaseApproval(id, approver.signBody(body));
    assert.equal(approved.decision, 'approve');
    assert.equal(approved.deploymentPerformed, false);
    assert.equal(approved.executionEnabled, false);
    assert.throws(() => s.recordReleaseApproval(id, approver.signBody(body)));
  } finally { s.close(); }
});
test('negative release decision is recorded without granting authority', () => {
  const s = new RunStore(':memory:');
  try {
    const { id, approver } = completeRun(s);
    const c = s.registerRelease(id, manifest);
    const signed = approver.signBody({ purpose: 'release-review-v1', runId: id, candidateFingerprint: c.fingerprint, decision: 'deny' });
    assert.equal(s.recordReleaseApproval(id, signed).decision, 'deny');
    assert.equal(s.releaseStatus(id).executionEnabled, false);
  } finally { s.close(); }
});
