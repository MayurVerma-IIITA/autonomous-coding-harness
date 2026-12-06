import { validateWorkspacePolicy } from './workspace.ts';

const controls = ['workspace-boundary', 'network-denial', 'credential-separation', 'non-admin-identity', 'cpu-limit', 'memory-limit', 'deadline', 'cleanup', 'audit'] as const;
type Control = typeof controls[number];
type Outcome = 'observed-pass' | 'observed-fail' | 'unverified';

function exact(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid assessment');
  const r = input as Record<string, unknown>;
  if (Object.keys(r).length !== fields.length || fields.some(f => !Object.hasOwn(r, f))) throw new Error('Unexpected assessment fields');
  return r;
}

/** Review operator-supplied observations only; no backend is contacted or launched. */
export function assessIsolation(input: unknown) {
  const a = exact(input, ['backend', 'policy', 'observations']);
  if (a.backend !== 'local-container' && a.backend !== 'disposable-vm' && a.backend !== 'managed-isolated-worker') throw new Error('Unsupported backend category');
  const policy = validateWorkspacePolicy(a.policy);
  if (!Array.isArray(a.observations) || a.observations.length > controls.length) throw new Error('Invalid observations');
  const observations = new Map<Control, Outcome>();
  for (const raw of a.observations) {
    const o = exact(raw, ['control', 'outcome', 'evidenceDigest']);
    const control = o.control as Control;
    if (!controls.includes(control) || observations.has(control)) throw new Error('Unknown or duplicate control');
    if (o.outcome !== 'observed-pass' && o.outcome !== 'observed-fail' && o.outcome !== 'unverified') throw new Error('Invalid observation outcome');
    if (o.outcome === 'unverified' ? o.evidenceDigest !== null : typeof o.evidenceDigest !== 'string' || !/^[a-f0-9]{64}$/.test(o.evidenceDigest)) throw new Error('Invalid evidence digest');
    observations.set(control, o.outcome);
  }
  const missing = controls.filter(c => !observations.has(c) || observations.get(c) === 'unverified');
  const failed = controls.filter(c => observations.get(c) === 'observed-fail');
  return { backend: a.backend, policy, missing, failed, documentationComplete: missing.length === 0 && failed.length === 0, runtimeIsolationVerified: false as const, executionEnabled: false as const };
}
