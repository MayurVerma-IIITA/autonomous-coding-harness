import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunStore } from '../src/core.ts';
import { buildContextPacket } from '../src/context.ts';
import { recommendModel } from '../src/routing.ts';
import { reviewer } from './fixtures.ts';

const revision = 'a'.repeat(40);
const policy = { network: 'denied', hostCredentials: false, productionAccess: false, maxDurationMs: 60000, maxMemoryMiB: 512, maxCpuCount: 2 };
const limits = { maxCostMicros: 1000, maxAttempts: 2, maxDurationMs: 60000 };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const evidence = (text: string) => ({ revision, artifactBase64: Buffer.from(text).toString('base64'), artifactDigest: hash(text) });
const cases = [
  { profile: 'web', requirement: 'Display a descriptive catalog title', task: 'Implement catalog heading' },
  { profile: 'api', requirement: 'Return a stable catalog response shape', task: 'Implement catalog response' },
  { profile: 'cli', requirement: 'Display a descriptive help message', task: 'Implement help output' },
] as const;

for (const item of cases) {
  test(`${item.profile} profile: full operator-controlled lifecycle survives restart`, () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-integration-'));
    const db = join(root, 'state.db');
    const key = reviewer(), approver = reviewer();
    let s = new RunStore(db);
    try {
      mkdirSync(join(root, 'project'));
      const id = s.create(limits);
      const plan = s.attachProfilePlan(id, item.profile, { requirements: [{ id: 'R1', description: item.requirement, mandatory: true }], tasks: [{ id: 'T1', description: item.task, requirements: ['R1'], dependsOn: [] }] });
      s.pinReviewer(id, key.pem); s.pinReleaseApprover(id, approver.pem);
      s.registerWorkspace(id, root, 'project', policy);
      const discovery = s.recordDiscovery(id, { needs: ['documentation'], catalog: [{ id: 'example-docs', provider: 'example', version: '1', category: 'documentation', access: 'read-only', source: 'https://example.com/docs' }] });
      s.approveDiscoveryMetadata(id, 'example-docs', discovery.recommendations[0].fingerprint);
      s.transition(id, 'active');
      s.updateTask(id, 'T1', 'start');
      const context = buildContextPacket(plan, { taskId: 'T1', revision, maxBytes: 2048, snippets: [{ id: 'fixture', revision, requirementIds: ['R1'], required: true, content: item.requirement }] });
      assert.equal(context.packet.references.length, 1);
      const route = recommendModel({ kind: 'routine-feature', complexity: 'medium', inputTokens: 100, outputTokens: 100, catalog: [{ id: 'example-model', tier: 'standard', approved: true, contextTokens: 4000, maxOutputTokens: 1000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 }] }, limits.maxCostMicros);
      assert.equal(route.recommendation?.estimatedMicros, '200');
      const reserve = s.reserve(id, Number(route.recommendation?.estimatedMicros));
      s.settleUsage(reserve, { provider: 'example', model: 'example-model', inputTokens: 80, cachedInputTokens: 10, outputTokens: 50, actualMicros: 130 });
      s.updateTask(id, 'T1', 'complete', evidence(`Synthetic task evidence: ${item.task}`));
      assert.throws(() => s.transition(id, 'review'), /Unfinished tasks/);
      s.close(); s = new RunStore(db);
      assert.equal(s.taskProgress(id).counts.completed, 1);
      assert.equal(s.usageSummary(id).totalSpentMicros, 130);
      assert.equal(s.discovery(id).recommendations[0].status, 'approved-metadata');
      assert.equal(s.workspaceStatus(id).unchanged, true);
      for (const task of s.plan(id).tasks.filter(t => t.id !== 'T1')) {
        s.updateTask(id, task.id, 'start');
        s.updateTask(id, task.id, 'complete', evidence(`Synthetic fixture for ${task.id}`));
      }
      s.transition(id, 'review');
      const challenge = s.reviewChallenge(id);
      const artifacts = plan.requirements.map(r => ({ requirementId: r.id, result: 'pass', artifactBase64: Buffer.from(`Synthetic review fixture for ${r.id}`).toString('base64'), artifactDigest: hash(`Synthetic review fixture for ${r.id}`) }));
      const incomplete = key.signBody({ ...challenge, revision, artifacts: artifacts.slice(0, 1) });
      assert.equal(s.recordReview(id, incomplete).passed, false);
      assert.throws(() => s.transition(id, 'completed'), /Passing review/);
      assert.equal(s.recordReview(id, key.signBody({ ...challenge, revision, artifacts })).passed, true);
      s.transition(id, 'completed');
      const candidate = s.registerRelease(id, { revision, artifactDigest: hash('synthetic artifact'), stagingDigest: hash('synthetic staging record'), rollbackDigest: hash('synthetic rollback record'), monitoringDigest: hash('synthetic monitoring record') });
      s.recordReleaseApproval(id, approver.signBody({ purpose: 'release-review-v1', runId: id, candidateFingerprint: candidate.fingerprint, decision: 'approve' }));
      const report = s.operationsReport(id);
      assert.equal(report.tasks?.percentComplete, 100);
      assert.equal(report.reviewState, 'passed'); assert.equal(report.releaseDecision, 'approve');
      assert.deepEqual(report.alerts, []);
      assert.equal(s.releaseStatus(id).deploymentPerformed, false);
    } finally { s.close(); rmSync(root, { recursive: true }); }
  });
}
