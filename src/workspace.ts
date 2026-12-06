import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export type WorkspacePolicy = Readonly<{
  network: 'denied'; hostCredentials: false; productionAccess: false;
  maxDurationMs: number; maxMemoryMiB: number; maxCpuCount: number;
}>;

function limit(value: unknown, min: number, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

export function validateWorkspacePolicy(input: unknown): WorkspacePolicy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid workspace policy');
  const p = input as Record<string, unknown>;
  const keys = ['network', 'hostCredentials', 'productionAccess', 'maxDurationMs', 'maxMemoryMiB', 'maxCpuCount'];
  if (Object.keys(p).length !== keys.length || keys.some(k => !Object.hasOwn(p, k))) throw new Error('Unknown or missing workspace policy fields');
  if (p.network !== 'denied' || p.hostCredentials !== false || p.productionAccess !== false) throw new Error('Workspace policy requires restricted access');
  return Object.freeze({ network: 'denied', hostCredentials: false, productionAccess: false, maxDurationMs: limit(p.maxDurationMs, 1, 3600000, 'duration'), maxMemoryMiB: limit(p.maxMemoryMiB, 64, 32768, 'memory'), maxCpuCount: limit(p.maxCpuCount, 1, 16, 'CPU count') });
}

/** Inspect an operator-selected existing directory. This is not a sandbox or runtime authorization. */
export function inspectWorkspace(parent: string, child: string, policy: unknown) {
  const limits = validateWorkspacePolicy(policy);
  if (!isAbsolute(parent) || !child || isAbsolute(child) || child.includes('\\') || child.includes('\0')) throw new Error('Expected an absolute parent and relative workspace path');
  const segments = child.split('/');
  if (segments.some(s => !s || s === '.' || s === '..')) throw new Error('Invalid workspace path');
  const root = realpathSync(parent);
  if (!lstatSync(root).isDirectory() || root === resolve(root, '..')) throw new Error('Expected a dedicated parent directory');
  let cursor = root;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    const info = lstatSync(cursor);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Workspace path must contain real directories');
  }
  const actual = realpathSync(cursor), rel = relative(root, actual);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('Workspace is outside the designated parent');
  const identity = lstatSync(actual, { bigint: true });
  if (!identity.isDirectory() || identity.isSymbolicLink()) throw new Error('Workspace identity changed during inspection');
  return { workspace: actual, identity: { device: identity.dev.toString(), inode: identity.ino.toString() }, policy: limits, runtimeIsolationVerified: false as const, executionEnabled: false as const };
}
