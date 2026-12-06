import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectWorkspace, validateWorkspacePolicy } from '../src/workspace.ts';

const policy = { network: 'denied', hostCredentials: false, productionAccess: false, maxDurationMs: 60000, maxMemoryMiB: 512, maxCpuCount: 2 };
test('validates restrictive workspace policy without claiming runtime enforcement', () => {
  assert.deepEqual(validateWorkspacePolicy(policy), policy);
  for (const change of [{ network: 'allowed' }, { hostCredentials: true }, { productionAccess: true }, { maxCpuCount: 0 }, { maxMemoryMiB: 999999 }, { extra: true }]) assert.throws(() => validateWorkspacePolicy({ ...policy, ...change }));
});
test('inspects an existing child directory and rejects invalid workspace paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-workspace-'));
  try {
    const root = join(dir, 'projects'); mkdirSync(root);
    const project = join(root, 'project'); mkdirSync(project);
    const external = join(dir, 'other'); mkdirSync(external);
    symlinkSync(external, join(root, 'link'), 'dir');
    const result = inspectWorkspace(root, 'project', policy);
    assert.equal(result.workspace, project);
    assert.equal(result.runtimeIsolationVerified, false);
    assert.equal(result.executionEnabled, false);
    for (const child of ['../other', 'link', '.', project, 'missing', 'project/../project']) assert.throws(() => inspectWorkspace(root, child, policy));
  } finally { rmSync(dir, { recursive: true }); }
});
