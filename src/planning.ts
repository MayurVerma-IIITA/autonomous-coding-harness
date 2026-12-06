import { createHash } from 'node:crypto';

export type Requirement = Readonly<{ id: string; description: string; mandatory: boolean }>;
export type Task = Readonly<{ id: string; description: string; requirements: readonly string[]; dependsOn: readonly string[] }>;
export type Plan = Readonly<{ requirements: readonly Requirement[]; tasks: readonly Task[]; fingerprint: string }>;
export type Evidence = Readonly<{ requirementId: string; revision: string; planFingerprint: string; result: 'pass' | 'fail'; artifactDigest: string }>;
type ObjectRecord = Record<string, unknown>;

function record(input: unknown, keys: string[]): ObjectRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected object');
  const r = input as ObjectRecord;
  if (Object.keys(r).length !== keys.length || keys.some(k => !Object.hasOwn(r, k))) throw new Error('Unexpected or missing fields');
  return r;
}
function str(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 10000) throw new Error('Invalid text');
  return v.trim();
}
function id(v: unknown): string {
  const s = str(v);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(s)) throw new Error('Invalid ID');
  return s;
}
function list(v: unknown): unknown[] {
  if (!Array.isArray(v) || v.length > 1000) throw new Error('Invalid list');
  return v;
}
function ids(v: unknown): readonly string[] {
  const a = list(v).map(id);
  if (new Set(a).size !== a.length) throw new Error('Duplicate reference');
  return Object.freeze(a);
}

/** Validate a proposed plan; this module does not execute tasks. */
export function validatePlan(input: unknown): Plan {
  const p = record(input, ['requirements', 'tasks']);
  const requirements = list(p.requirements).map(v => {
    const r = record(v, ['id', 'description', 'mandatory']);
    if (typeof r.mandatory !== 'boolean') throw new Error('Invalid mandatory flag');
    return Object.freeze({ id: id(r.id), description: str(r.description), mandatory: r.mandatory });
  });
  if (!requirements.some(r => r.mandatory)) throw new Error('No mandatory requirement');
  const requirementIds = new Set(requirements.map(r => r.id));
  if (requirementIds.size !== requirements.length) throw new Error('Duplicate requirement');
  const tasks = list(p.tasks).map(v => {
    const t = record(v, ['id', 'description', 'requirements', 'dependsOn']);
    const refs = ids(t.requirements);
    if (!refs.length || refs.some(r => !requirementIds.has(r))) throw new Error('Task must trace to a known requirement');
    return Object.freeze({ id: id(t.id), description: str(t.description), requirements: refs, dependsOn: ids(t.dependsOn) });
  });
  const covered = new Set(tasks.flatMap(t => t.requirements));
  if (requirements.some(r => r.mandatory && !covered.has(r.id))) throw new Error('Mandatory requirement is not planned');
  const taskIds = new Set(tasks.map(t => t.id));
  if (taskIds.size !== tasks.length) throw new Error('Duplicate task');
  if (tasks.some(t => t.dependsOn.some(d => d === t.id || !taskIds.has(d)))) throw new Error('Invalid dependency');
  const sorted = topologicalOrder(tasks);
  const canonical = { requirements: Object.freeze(requirements), tasks: Object.freeze(sorted) };
  return Object.freeze({ ...canonical, fingerprint: createHash('sha256').update(JSON.stringify(canonical)).digest('hex') });
}

function topologicalOrder(tasks: readonly Task[]): Task[] {
  const result: Task[] = [], done = new Set<string>();
  while (result.length < tasks.length) {
    const ready = tasks.filter(t => !done.has(t.id) && t.dependsOn.every(d => done.has(d))).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (!ready.length) throw new Error('Dependency cycle');
    for (const t of ready) { result.push(t); done.add(t.id); }
  }
  return result;
}

/** Return readiness for review only, not an execution directive. */
export function readyTasks(plan: Plan, completedTaskIds: readonly string[]): readonly Task[] {
  const completed = new Set(completedTaskIds);
  const known = new Set(plan.tasks.map(t => t.id));
  if (completed.size !== completedTaskIds.length || [...completed].some(t => !known.has(t))) throw new Error('Invalid completed tasks');
  if (plan.tasks.some(t => completed.has(t.id) && t.dependsOn.some(d => !completed.has(d)))) throw new Error('Inconsistent completion state');
  return plan.tasks.filter(t => !completed.has(t.id) && t.dependsOn.every(d => completed.has(d)));
}

function digest(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) throw new Error('Invalid SHA-256 digest');
  return v;
}
/** Evaluate trusted, independently collected evidence against a reviewed plan and exact revision. */
export function evaluateGates(plan: Plan, revision: string, input: unknown): { passed: boolean; missing: string[]; failed: string[]; stale: number; invalid: number } {
  if (typeof revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error('Invalid revision');
  const evidence = new Map<string, Evidence>();
  let stale = 0, invalid = 0;
  const known = new Set(plan.requirements.map(r => r.id));
  for (const v of list(input)) {
    try {
      const e = record(v, ['requirementId', 'revision', 'planFingerprint', 'result', 'artifactDigest']);
      const requirementId = id(e.requirementId);
      if (!known.has(requirementId) || (e.result !== 'pass' && e.result !== 'fail')) throw new Error('Invalid evidence');
      const artifactDigest = digest(e.artifactDigest), planFingerprint = digest(e.planFingerprint);
      if (e.revision !== revision || planFingerprint !== plan.fingerprint) { stale++; continue; }
      if (evidence.has(requirementId)) { invalid++; continue; }
      evidence.set(requirementId, { requirementId, revision, planFingerprint, result: e.result, artifactDigest });
    } catch { invalid++; }
  }
  const required = plan.requirements.filter(r => r.mandatory);
  const missing = required.filter(r => !evidence.has(r.id)).map(r => r.id);
  const failed = required.filter(r => evidence.get(r.id)?.result === 'fail').map(r => r.id);
  return { passed: !missing.length && !failed.length && !invalid && !stale, missing, failed, stale, invalid };
}
