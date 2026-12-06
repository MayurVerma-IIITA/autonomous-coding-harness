import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessIsolation } from '../src/isolation.ts';

const policy = { network: 'denied', hostCredentials: false, productionAccess: false, maxDurationMs: 60000, maxMemoryMiB: 512, maxCpuCount: 2 };
const input = { backend: 'disposable-vm', policy, observations: [] };
test('missing or failed controls prevent complete documentation', () => {
  const r = assessIsolation(input);
  assert.equal(r.missing.length, 9);
  assert.equal(r.documentationComplete, false);
  const failed = assessIsolation({ ...input, observations: [{ control: 'network-denial', outcome: 'observed-fail', evidenceDigest: 'a'.repeat(64) }] });
  assert.deepEqual(failed.failed, ['network-denial']);
  assert.equal(failed.documentationComplete, false);
});
test('complete metadata cannot grant runtime authorization', () => {
  const controls = assessIsolation(input).missing;
  const r = assessIsolation({ ...input, observations: controls.map(control => ({ control, outcome: 'observed-pass', evidenceDigest: 'b'.repeat(64) })) });
  assert.equal(r.documentationComplete, true);
  assert.equal(r.runtimeIsolationVerified, false);
  assert.equal(r.executionEnabled, false);
});
test('rejects duplicate controls, invalid evidence and unsupported backends', () => {
  const o = { control: 'audit', outcome: 'observed-pass', evidenceDigest: 'c'.repeat(64) };
  assert.throws(() => assessIsolation({ ...input, observations: [o,o] }));
  assert.throws(() => assessIsolation({ ...input, observations: [{ ...o, evidenceDigest: null }] }));
  assert.throws(() => assessIsolation({ ...input, backend: 'host-direct' }));
});
