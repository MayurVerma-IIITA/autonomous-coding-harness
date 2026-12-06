import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewer, artifact, taskEvidence } from './fixtures.ts';

test('operator CLI persists state and refuses unreviewed completion', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-cli-'));
  const db = join(dir, 'state.db');
  const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', db, ...args], { encoding: 'utf8' });
  try {
    const config = join(dir, 'limits.json'), plan = join(dir, 'plan.json'), evidence = join(dir, 'evidence.json');
    writeFileSync(config, JSON.stringify({ maxCostMicros: 100, maxAttempts: 2, maxDurationMs: 60000 }));
    writeFileSync(plan, JSON.stringify({ requirements: [{ id: 'R1', description: 'Show title', mandatory: true }], tasks: [{ id: 'T1', description: 'Show title', requirements: ['R1'], dependsOn: [] }] }));
    const created = cli('create', config); assert.equal(created.status, 0, created.stderr);
    const id = JSON.parse(created.stdout).id;
    const attached = cli('plan', id, plan); assert.equal(attached.status, 0, attached.stderr);
    const rkey = reviewer(), key = join(dir, 'public.pem'); writeFileSync(key, rkey.pem);
    assert.equal(cli('pin-reviewer', id, key).status, 0);
    assert.equal(cli('transition', id, 'active').status, 0);
    assert.equal(cli('transition', id, 'review').status, 1);
    assert.equal(cli('task', id, 'T1', 'start').status, 0);
    writeFileSync(evidence, JSON.stringify(taskEvidence));
    assert.equal(cli('complete-task', id, 'T1', evidence).status, 0);
    assert.equal(JSON.parse(cli('progress', id).stdout).percentComplete, 100);
    assert.equal(cli('transition', id, 'review').status, 0);
    assert.equal(cli('transition', id, 'completed').status, 1);
    const revision = 'a'.repeat(40);
    const challenge = JSON.parse(cli('challenge', id).stdout);
    writeFileSync(evidence, JSON.stringify({ ...challenge, revision, artifacts: [artifact()] }));
    assert.equal(cli('review', id, evidence).status, 1);
    writeFileSync(evidence, JSON.stringify(rkey.signBody({ ...challenge, revision, artifacts: [artifact()] })));
    assert.equal(cli('review', id, evidence).status, 0);
    assert.equal(cli('transition', id, 'completed').status, 0);
    assert.equal(JSON.parse(cli('status', id).stdout).status, 'completed');
  } finally { rmSync(dir, { recursive: true }); }
});
