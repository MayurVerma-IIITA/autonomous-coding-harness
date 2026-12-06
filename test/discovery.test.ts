import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryReport } from '../src/discovery.ts';
import { RunStore } from '../src/core.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const doc = { id: 'docs', provider: 'example', version: '1.0', category: 'documentation', access: 'read-only', source: 'https://example.com/docs' };
const input = { needs: ['documentation', 'design-reference'], catalog: [doc], approvals: [] };

test('reports relevant read-only metadata without granting execution', () => {
  const r = discoveryReport(input);
  assert.equal(r.recommendations[0].status, 'recommended-for-review');
  assert.deepEqual(r.missing, ['design-reference']);
  assert.equal(r.executionEnabled, false);
  const approvals = [{ id: 'docs', fingerprint: r.recommendations[0].fingerprint }];
  assert.equal(discoveryReport({ ...input, approvals }).recommendations[0].status, 'approved-metadata');
  assert.equal(discoveryReport({ ...input, approvals, catalog: [{ ...doc, version: '2.0' }] }).recommendations[0].status, 'recommended-for-review');
});
test('rejects write and unknown access even if metadata is approved', () => {
  for (const access of ['write', 'unknown']) {
    const i = { ...input, catalog: [{ ...doc, access }] };
    const r = discoveryReport(i);
    const approvals = [{ id: 'docs', fingerprint: r.recommendations[0].fingerprint }];
    assert.equal(discoveryReport({ ...i, approvals }).recommendations[0].status, 'not-recommended');
  }
});
test('rejects unrecognized metadata, duplicate IDs and unsupported categories', () => {
  assert.throws(() => discoveryReport({ ...input, catalog: [{ ...doc, command: 'ignored' }] }));
  assert.throws(() => discoveryReport({ ...input, catalog: [doc, doc] }));
  assert.throws(() => discoveryReport({ ...input, needs: ['other'] }));
  assert.throws(() => discoveryReport({ ...input, catalog: [{ ...doc, source: 'file:///tmp/doc' }] }));
});

test('persisted approvals are run-scoped, audited and invalidated by metadata changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-discovery-'));
  const path = join(dir, 'state.db');
  const limits = { maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 };
  const snapshot = { needs: input.needs, catalog: input.catalog };
  try {
    const a = new RunStore(path);
    const run = a.create(limits), other = a.create(limits);
    const report = a.recordDiscovery(run, snapshot);
    assert.throws(() => a.recordDiscovery(run, input));
    assert.throws(() => a.approveDiscoveryMetadata(run, 'docs', '0'.repeat(64)));
    assert.equal(a.approveDiscoveryMetadata(run, 'docs', report.recommendations[0].fingerprint).recommendations[0].status, 'approved-metadata');
    a.recordDiscovery(other, snapshot);
    assert.equal(a.discovery(other).recommendations[0].status, 'recommended-for-review');
    a.close();
    const b = new RunStore(path);
    try {
      assert.equal(b.discovery(run).recommendations[0].status, 'approved-metadata');
      assert.throws(() => b.recordDiscovery(run, { ...snapshot, needs: ['build-report'] }));
      b.recordDiscovery(run, { ...snapshot, catalog: [{ ...doc, version: '2.0' }] });
      assert.equal(b.discovery(run).recommendations[0].status, 'recommended-for-review');
      b.recordDiscovery(run, snapshot);
      assert.equal(b.discovery(run).recommendations[0].status, 'recommended-for-review');
      assert.ok(b.events(run).some(e => e.kind === 'discovery-metadata-invalidated'));
      assert.ok(b.events(run).some(e => e.kind === 'discovery-metadata-approved'));
    } finally { b.close(); }
  } finally { rmSync(dir, { recursive: true }); }
});
