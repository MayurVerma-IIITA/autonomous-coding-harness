import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryReport } from '../src/discovery.ts';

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
