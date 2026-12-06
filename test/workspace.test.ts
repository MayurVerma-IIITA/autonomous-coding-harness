import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, renameSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectWorkspace, validateWorkspacePolicy } from '../src/workspace.ts';
import { RunStore } from '../src/core.ts';

const policy = { network: 'denied', hostCredentials: false, productionAccess: false, maxDurationMs: 60000, maxMemoryMiB: 512, maxCpuCount: 2 };
test('validates restrictive workspace policy without claiming runtime enforcement', () => {
  assert.deepEqual(validateWorkspacePolicy(policy), policy);
  for (const change of [{ network: 'allowed' }, { hostCredentials: true }, { productionAccess: true }, { maxCpuCount: 0 }, { maxMemoryMiB: 999999 }, { extra: true }]) assert.throws(() => validateWorkspacePolicy({ ...policy, ...change }));
});
test('workspace registration persists and detects a replaced directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-workspace-reg-'));
  try {
    mkdirSync(join(dir, 'project'));
    const db = join(dir, 'state.db');
    const first = new RunStore(db);
    const limits = { maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 };
    const id = first.create(limits), other = first.create(limits);
    assert.throws(() => first.registerWorkspace(id, dir, 'project', { ...policy, maxDurationMs: 60001 }));
    first.registerWorkspace(id, dir, 'project', policy);
    assert.throws(() => first.registerWorkspace(id, dir, 'project', policy));
    assert.throws(() => first.workspaceStatus(other));
    first.close();
    const second = new RunStore(db);
    try {
      assert.equal(second.workspaceStatus(id).unchanged, true);
      assert.ok(second.events(id).some(e => e.kind === 'workspace-registered'));
      renameSync(join(dir, 'project'), join(dir, 'old-project'));
      mkdirSync(join(dir, 'project'));
      assert.equal(second.workspaceStatus(id).unchanged, false);
      assert.equal(second.workspaceStatus(id).executionEnabled, false);
    } finally { second.close(); }
  } finally { rmSync(dir, { recursive: true }); }
});
test('inspects an existing child directory and rejects invalid workspace paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-workspace-'));
  try {
    const root = join(dir, 'projects'); mkdirSync(root);
    const project = join(root, 'project'); mkdirSync(project);
    const external = join(dir, 'other'); mkdirSync(external);
    // Windows directory junctions do not require elevated symlink privileges.
    const link = join(root, 'link');
    symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    const result = inspectWorkspace(root, 'project', policy);
    assert.equal(result.workspace, project);
    assert.equal(result.runtimeIsolationVerified, false);
    assert.equal(result.executionEnabled, false);
    for (const child of ['../other', 'link', '.', project, 'missing', 'project/../project']) assert.throws(() => inspectWorkspace(root, child, policy));
  } finally { rmSync(dir, { recursive: true }); }
});
