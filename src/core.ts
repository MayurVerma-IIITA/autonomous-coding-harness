import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { validatePlan } from './planning.ts';
import { normalizeReviewerKey, verifyReview } from './review.ts';
import { discoveryReport } from './discovery.ts';
import { inspectWorkspace } from './workspace.ts';
import { profilePlan } from './profiles.ts';
import { validateUsage } from './usage.ts';
import { releaseManifest, verifyReleaseApproval } from './release.ts';

export type Limits = Readonly<{ maxCostMicros: number; maxAttempts: number; maxDurationMs: number }>;
export type Status = 'planned' | 'active' | 'review' | 'completed' | 'blocked' | 'cancelled';
export type TaskStatus = 'pending' | 'in-progress' | 'completed' | 'blocked';
export type TaskAction = 'start' | 'complete' | 'block' | 'reopen';
type TaskEvidence = Readonly<{ revision: string; artifactDigest: string }>;
function validateTaskEvidence(input: unknown): TaskEvidence {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Task evidence required');
  const e = input as Record<string, unknown>;
  if (Object.keys(e).length !== 3 || typeof e.revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(e.revision) || typeof e.artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(e.artifactDigest) || typeof e.artifactBase64 !== 'string' || !e.artifactBase64.length || e.artifactBase64.length > 512 * 1024) throw new Error('Invalid task evidence');
  const bytes = Buffer.from(e.artifactBase64, 'base64');
  if (bytes.toString('base64') !== e.artifactBase64 || createHash('sha256').update(bytes).digest('hex') !== e.artifactDigest) throw new Error('Task evidence digest mismatch');
  return { revision: e.revision, artifactDigest: e.artifactDigest };
}
export type Capability = 'read-project' | 'write-project' | 'run-tests' | 'release-production';
type Run = { id: string; status: Status; spent: number; reserved: number; attempts: number; created: number; limits: Limits };

function positive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${label}`);
  return value;
}

export function validateLimits(value: unknown): Limits {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid limits');
  const v = value as Record<string, unknown>;
  const keys = ['maxCostMicros', 'maxAttempts', 'maxDurationMs'];
  if (Object.keys(v).some(k => !keys.includes(k))) throw new Error('Unknown limit');
  return Object.freeze({ maxCostMicros: positive(v.maxCostMicros, 'cost'), maxAttempts: positive(v.maxAttempts, 'attempts'), maxDurationMs: positive(v.maxDurationMs, 'duration') });
}

const transitions: Record<Status, readonly Status[]> = {
  planned: ['active', 'blocked', 'cancelled'], active: ['review', 'blocked', 'cancelled'],
  review: ['active', 'completed', 'blocked', 'cancelled'], completed: [], blocked: [], cancelled: [],
};

/** Pure policy decision; actual execution isolation is a later phase. */
export function permits(grants: readonly string[], action: Capability): boolean {
  return action !== 'release-production' && ['read-project', 'write-project', 'run-tests'].includes(action) && grants.includes(action);
}

export class RunStore {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, status TEXT NOT NULL, spent INTEGER NOT NULL, reserved INTEGER NOT NULL, attempts INTEGER NOT NULL, created INTEGER NOT NULL, limits TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), kind TEXT NOT NULL, payload TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), amount INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS usage_records (reservation_id TEXT PRIMARY KEY REFERENCES reservations(id), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS plans (run_id TEXT PRIMARY KEY REFERENCES runs(id), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reviews (run_id TEXT PRIMARY KEY REFERENCES runs(id), revision TEXT NOT NULL, evidence TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reviewer_keys (run_id TEXT PRIMARY KEY REFERENCES runs(id), public_key TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS review_sessions (run_id TEXT PRIMARY KEY REFERENCES runs(id), nonce TEXT NOT NULL, bundle TEXT);
      CREATE TABLE IF NOT EXISTS discovery_snapshots (seq INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), snapshot TEXT NOT NULL, report TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS discovery_approvals (run_id TEXT NOT NULL REFERENCES runs(id), entry_id TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(run_id,entry_id));
      CREATE TABLE IF NOT EXISTS workspace_registrations (run_id TEXT PRIMARY KEY REFERENCES runs(id), parent TEXT NOT NULL, child TEXT NOT NULL, inspection TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_states (run_id TEXT NOT NULL REFERENCES runs(id), task_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','in-progress','completed','blocked')), PRIMARY KEY(run_id,task_id));
      CREATE TABLE IF NOT EXISTS task_attempts (run_id TEXT NOT NULL, task_id TEXT NOT NULL, count INTEGER NOT NULL CHECK(count>=0), PRIMARY KEY(run_id,task_id), FOREIGN KEY(run_id,task_id) REFERENCES task_states(run_id,task_id));
      CREATE TABLE IF NOT EXISTS task_evidence (run_id TEXT NOT NULL, task_id TEXT NOT NULL, revision TEXT NOT NULL, artifact_digest TEXT NOT NULL, PRIMARY KEY(run_id,task_id), FOREIGN KEY(run_id,task_id) REFERENCES task_states(run_id,task_id));
      CREATE TABLE IF NOT EXISTS release_approvers (run_id TEXT PRIMARY KEY REFERENCES runs(id), public_key TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS release_candidates (run_id TEXT PRIMARY KEY REFERENCES runs(id), manifest TEXT NOT NULL, fingerprint TEXT NOT NULL, approval TEXT);`);
  }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  private event(id: string, kind: string, payload: unknown) {
    this.db.prepare('INSERT INTO events(run_id,kind,payload,time) VALUES(?,?,?,?)').run(id, kind, JSON.stringify(payload), Date.now());
  }
  create(input: unknown): string {
    const limits = validateLimits(input), id = randomUUID();
    return this.tx(() => {
      this.db.prepare('INSERT INTO runs VALUES(?,?,?,?,?,?,?)').run(id, 'planned', 0, 0, 0, Date.now(), JSON.stringify(limits));
      this.event(id, 'created', limits); return id;
    });
  }
  read(id: string): Run {
    const row = this.db.prepare('SELECT * FROM runs WHERE id=?').get(id);
    if (!row) throw new Error('Run not found');
    return { ...row, limits: validateLimits(JSON.parse(String(row.limits))) } as Run;
  }
  transition(id: string, next: Status) {
    this.tx(() => {
      const run = this.read(id);
      if (!transitions[run.status].includes(next)) throw new Error('Illegal transition');
      if (next === 'completed') {
        if (!this.taskProgress(id).allCompleted) throw new Error('Unfinished tasks');
        if (run.reserved !== 0) throw new Error('Unsettled reservations');
        const review = this.db.prepare('SELECT * FROM review_sessions WHERE run_id=?').get(id);
        if (!review?.bundle || !verifyReview(this.plan(id), id, String(review.nonce), this.reviewerKey(id), JSON.parse(String(review.bundle))).passed) throw new Error('Passing review required');
      }
      if (next === 'active') {
        this.plan(id);
        this.reviewerKey(id);
        this.initializeTaskStates(id);
        if (run.status === 'review') {
          this.db.prepare("UPDATE task_states SET status='pending' WHERE run_id=?").run(id);
          this.db.prepare('DELETE FROM task_evidence WHERE run_id=?').run(id);
          this.event(id, 'tasks-reset-for-review', {});
        }
        this.db.prepare('DELETE FROM reviews WHERE run_id=?').run(id);
        this.db.prepare('DELETE FROM review_sessions WHERE run_id=?').run(id);
      }
      if (next === 'review') {
        if (!this.taskProgress(id).allCompleted) throw new Error('Unfinished tasks');
        this.db.prepare('INSERT INTO review_sessions(run_id,nonce) VALUES(?,?)').run(id, randomUUID());
      }
      this.db.prepare('UPDATE runs SET status=? WHERE id=?').run(next, id);
      this.event(id, 'transition', { from: run.status, to: next });
    });
  }
  attachPlan(id: string, input: unknown) {
    const plan = validatePlan(input);
    return this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Plan can only be attached before activation');
      this.db.prepare('INSERT INTO plans VALUES(?,?)').run(id, JSON.stringify({ requirements: plan.requirements, tasks: plan.tasks }));
      this.initializeTaskStates(id);
      this.event(id, 'plan-attached', { fingerprint: plan.fingerprint });
      return plan;
    });
  }
  attachProfilePlan(id: string, profile: unknown, input: unknown) {
    const reviewed = profilePlan(profile, input);
    return this.attachPlan(id, { requirements: reviewed.requirements, tasks: reviewed.tasks });
  }
  plan(id: string) {
    const row = this.db.prepare('SELECT body FROM plans WHERE run_id=?').get(id);
    if (!row) throw new Error('No attached plan');
    return validatePlan(JSON.parse(String(row.body)));
  }
  private initializeTaskStates(id: string) {
    const stmt = this.db.prepare("INSERT OR IGNORE INTO task_states VALUES(?,?,'pending')");
    for (const task of this.plan(id).tasks) stmt.run(id, task.id);
  }
  taskProgress(id: string) {
    const run = this.read(id), plan = this.plan(id);
    const rows = this.db.prepare('SELECT task_id,status FROM task_states WHERE run_id=?').all(id);
    const states = new Map(rows.map(r => [String(r.task_id), String(r.status) as TaskStatus]));
    const attempts = new Map(this.db.prepare('SELECT task_id,count FROM task_attempts WHERE run_id=?').all(id).map(r => [String(r.task_id), Number(r.count)]));
    const evidence = new Map(this.db.prepare('SELECT task_id,revision,artifact_digest FROM task_evidence WHERE run_id=?').all(id).map(r => [String(r.task_id), { revision: String(r.revision), artifactDigest: String(r.artifact_digest) }]));
    const tasks = plan.tasks.map(t => ({ id: t.id, status: states.get(t.id) ?? 'pending' as TaskStatus, dependsOn: t.dependsOn, attempts: attempts.get(t.id) ?? 0, evidence: evidence.get(t.id) ?? null }));
    const counts = { pending: 0, 'in-progress': 0, completed: 0, blocked: 0 };
    for (const t of tasks) counts[t.status]++;
    const ready = run.status === 'active' && counts['in-progress'] === 0 ? tasks.filter(t => t.status === 'pending' && t.attempts < run.limits.maxAttempts && t.dependsOn.every(d => states.get(d) === 'completed' && evidence.has(d))).map(t => t.id) : [];
    const exhausted = tasks.filter(t => t.status !== 'completed' && t.attempts >= run.limits.maxAttempts).map(t => t.id);
    return { runId: id, runStatus: run.status, total: tasks.length, counts, percentComplete: Math.floor(100 * counts.completed / tasks.length), allCompleted: counts.completed === tasks.length && tasks.every(t => t.evidence !== null), ready, exhausted, tasks };
  }
  /** Updates operator bookkeeping only; does not schedule or execute code. */
  updateTask(id: string, taskId: string, action: TaskAction, evidence?: unknown) {
    return this.tx(() => {
      const run = this.read(id);
      if (run.status !== 'active') throw new Error('Run not active');
      this.initializeTaskStates(id);
      const progress = this.taskProgress(id), task = progress.tasks.find(t => t.id === taskId);
      if (!task) throw new Error('Unknown task');
      if (action !== 'complete' && evidence !== undefined) throw new Error('Evidence only accepted on completion');
      let next: TaskStatus;
      if (action === 'start' && task.status === 'pending' && progress.ready.includes(taskId)) {
        if (Date.now() - run.created >= run.limits.maxDurationMs) throw new Error('Deadline exceeded');
        this.db.prepare('INSERT INTO task_attempts VALUES(?,?,1) ON CONFLICT(run_id,task_id) DO UPDATE SET count=count+1').run(id, taskId);
        next = 'in-progress';
      } else if (action === 'complete' && task.status === 'in-progress') {
        const verified = validateTaskEvidence(evidence);
        this.db.prepare('INSERT INTO task_evidence VALUES(?,?,?,?)').run(id, taskId, verified.revision, verified.artifactDigest);
        this.event(id, 'task-evidence-recorded', { taskId, ...verified });
        next = 'completed';
      }
      else if (action === 'block' && task.status === 'in-progress') next = 'blocked';
      else if (action === 'reopen' && task.status === 'blocked' && task.attempts < run.limits.maxAttempts) next = 'pending';
      else throw new Error('Illegal task transition or unmet dependencies');
      this.db.prepare('UPDATE task_states SET status=? WHERE run_id=? AND task_id=?').run(next, id, taskId);
      this.event(id, 'task-transition', { taskId, from: task.status, to: next });
      return this.taskProgress(id);
    });
  }
  /** Bind an operator-selected workspace's point-in-time metadata to a run. */
  registerWorkspace(id: string, parent: string, child: string, policy: unknown) {
    return this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Workspace must be registered before activation');
      const inspection = inspectWorkspace(parent, child, policy);
      if (inspection.policy.maxDurationMs > this.read(id).limits.maxDurationMs) throw new Error('Workspace duration exceeds run limit');
      this.db.prepare('INSERT INTO workspace_registrations VALUES(?,?,?,?)').run(id, parent, child, JSON.stringify(inspection));
      this.event(id, 'workspace-registered', { policy: inspection.policy, runtimeIsolationVerified: false });
      return inspection;
    });
  }
  workspaceStatus(id: string) {
    this.read(id);
    const row = this.db.prepare('SELECT * FROM workspace_registrations WHERE run_id=?').get(id);
    if (!row) throw new Error('No workspace registration');
    const registered = JSON.parse(String(row.inspection));
    try {
      const current = inspectWorkspace(String(row.parent), String(row.child), registered.policy);
      const unchanged = current.workspace === registered.workspace && current.identity.device === registered.identity.device && current.identity.inode === registered.identity.inode;
      return { registered, unchanged, runtimeIsolationVerified: false as const, executionEnabled: false as const };
    } catch {
      return { registered, unchanged: false, runtimeIsolationVerified: false as const, executionEnabled: false as const };
    }
  }
  private latestDiscovery(id: string) {
    const row = this.db.prepare('SELECT * FROM discovery_snapshots WHERE run_id=? ORDER BY seq DESC LIMIT 1').get(id);
    if (!row) throw new Error('No discovery snapshot');
    return row;
  }
  private discoveryApprovals(id: string) {
    return this.db.prepare('SELECT entry_id AS id,fingerprint FROM discovery_approvals WHERE run_id=? ORDER BY entry_id').all(id);
  }
  /** Store advisory metadata, never runtime tool permissions. */
  recordDiscovery(id: string, input: unknown) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid snapshot');
    const data = input as Record<string, unknown>;
    if (Object.keys(data).length !== 2 || !Object.hasOwn(data, 'needs') || !Object.hasOwn(data, 'catalog')) throw new Error('Expected needs and catalog only');
    return this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Discovery is only available before activation');
      const preliminary = discoveryReport({ needs: data.needs, catalog: data.catalog, approvals: this.discoveryApprovals(id) });
      const previous = this.db.prepare('SELECT snapshot FROM discovery_snapshots WHERE run_id=? ORDER BY seq DESC LIMIT 1').get(id);
      if (previous && JSON.stringify([...JSON.parse(String(previous.snapshot)).needs].sort()) !== JSON.stringify([...(data.needs as string[])].sort())) throw new Error('Project needs changed; create a new reviewed run');
      for (const approval of this.discoveryApprovals(id)) {
        if (!preliminary.recommendations.some(x => x.id === approval.id && x.fingerprint === approval.fingerprint && x.status === 'approved-metadata')) {
          this.db.prepare('DELETE FROM discovery_approvals WHERE run_id=? AND entry_id=?').run(id, approval.id);
          this.event(id, 'discovery-metadata-invalidated', { entryId: approval.id, fingerprint: approval.fingerprint });
        }
      }
      const report = discoveryReport({ needs: data.needs, catalog: data.catalog, approvals: this.discoveryApprovals(id) });
      const snapshot = JSON.stringify(data);
      this.db.prepare('INSERT INTO discovery_snapshots(run_id,snapshot,report,time) VALUES(?,?,?,?)').run(id, snapshot, JSON.stringify(report), Date.now());
      this.event(id, 'discovery-recorded', { recommendations: report.recommendations.length, missing: report.missing });
      return report;
    });
  }
  discovery(id: string) {
    this.read(id);
    const row = this.latestDiscovery(id);
    const snapshot = JSON.parse(String(row.snapshot));
    return discoveryReport({ ...snapshot, approvals: this.discoveryApprovals(id) });
  }
  approveDiscoveryMetadata(id: string, entryId: string, fingerprint: string) {
    return this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Approval is only available before activation');
      const item = this.discovery(id).recommendations.find(x => x.id === entryId && x.fingerprint === fingerprint);
      if (!item || item.status !== 'recommended-for-review') throw new Error('No matching eligible metadata entry');
      this.db.prepare('INSERT INTO discovery_approvals VALUES(?,?,?) ON CONFLICT(run_id,entry_id) DO UPDATE SET fingerprint=excluded.fingerprint').run(id, entryId, fingerprint);
      this.event(id, 'discovery-metadata-approved', { entryId, fingerprint, executionEnabled: false });
      return this.discovery(id);
    });
  }
  pinReviewer(id: string, pem: string) {
    const key = normalizeReviewerKey(pem);
    this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Reviewer must be pinned before activation');
      const release = this.db.prepare('SELECT public_key FROM release_approvers WHERE run_id=?').get(id);
      if (release?.public_key === key) throw new Error('Release approver must have a separate key');
      this.db.prepare('INSERT INTO reviewer_keys VALUES(?,?)').run(id, key);
      this.event(id, 'reviewer-pinned', {});
    });
  }
  pinReleaseApprover(id: string, pem: string) {
    const key = normalizeReviewerKey(pem);
    this.tx(() => {
      if (this.read(id).status !== 'planned') throw new Error('Release approver must be pinned before activation');
      const reviewer = this.db.prepare('SELECT public_key FROM reviewer_keys WHERE run_id=?').get(id);
      if (reviewer?.public_key === key) throw new Error('Release approver must have a separate key');
      this.db.prepare('INSERT INTO release_approvers VALUES(?,?)').run(id, key);
      this.event(id, 'release-approver-pinned', {});
    });
  }
  private releaseApprover(id: string): string {
    const row = this.db.prepare('SELECT public_key FROM release_approvers WHERE run_id=?').get(id);
    if (!row) throw new Error('Release approver key required');
    return String(row.public_key);
  }
  registerRelease(id: string, input: unknown) {
    return this.tx(() => {
      if (this.read(id).status !== 'completed') throw new Error('Completed run required');
      this.releaseApprover(id);
      const review = this.db.prepare('SELECT * FROM review_sessions WHERE run_id=?').get(id);
      if (!review?.bundle) throw new Error('Passing review required');
      const bundle = JSON.parse(String(review.bundle));
      if (!verifyReview(this.plan(id), id, String(review.nonce), this.reviewerKey(id), bundle).passed) throw new Error('Passing review required');
      const candidate = releaseManifest(input, JSON.parse(bundle.payload).revision);
      this.db.prepare('INSERT INTO release_candidates(run_id,manifest,fingerprint) VALUES(?,?,?)').run(id, JSON.stringify(candidate.manifest), candidate.fingerprint);
      this.event(id, 'release-candidate-recorded', { fingerprint: candidate.fingerprint });
      return this.releaseStatus(id);
    });
  }
  releaseStatus(id: string) {
    this.read(id);
    const row = this.db.prepare('SELECT * FROM release_candidates WHERE run_id=?').get(id);
    if (!row) throw new Error('No release candidate');
    const manifest = JSON.parse(String(row.manifest));
    if (releaseManifest(manifest, manifest.revision).fingerprint !== row.fingerprint) throw new Error('Release manifest fingerprint mismatch');
    const decision = row.approval ? verifyReleaseApproval(JSON.parse(String(row.approval)), this.releaseApprover(id), id, String(row.fingerprint)) : null;
    return { runId: id, manifest, fingerprint: String(row.fingerprint), decision, deploymentPerformed: false as const, executionEnabled: false as const };
  }
  recordReleaseApproval(id: string, bundle: unknown) {
    return this.tx(() => {
      const candidate = this.releaseStatus(id);
      if (candidate.decision !== null) throw new Error('Release decision already recorded');
      const decision = verifyReleaseApproval(bundle, this.releaseApprover(id), id, candidate.fingerprint);
      this.db.prepare('UPDATE release_candidates SET approval=? WHERE run_id=?').run(JSON.stringify(bundle), id);
      this.event(id, 'release-decision-recorded', { fingerprint: candidate.fingerprint, decision });
      return this.releaseStatus(id);
    });
  }
  private reviewerKey(id: string): string {
    const row = this.db.prepare('SELECT public_key FROM reviewer_keys WHERE run_id=?').get(id);
    if (!row) throw new Error('Reviewer key required');
    return String(row.public_key);
  }
  reviewChallenge(id: string) {
    if (this.read(id).status !== 'review') throw new Error('Run is not under review');
    const row = this.db.prepare('SELECT nonce FROM review_sessions WHERE run_id=?').get(id);
    if (!row) throw new Error('No review session');
    return { runId: id, nonce: String(row.nonce), planFingerprint: this.plan(id).fingerprint };
  }
  /** Accept only a review signed by the reviewer pinned before activation. */
  recordReview(id: string, bundle: unknown) {
    return this.tx(() => {
      const challenge = this.reviewChallenge(id);
      const result = verifyReview(this.plan(id), id, challenge.nonce, this.reviewerKey(id), bundle);
      this.db.prepare('UPDATE review_sessions SET bundle=? WHERE run_id=?').run(JSON.stringify(bundle), id);
      this.event(id, 'review-recorded', { result });
      return result;
    });
  }
  reserve(id: string, maximumMicros: number): string {
    positive(maximumMicros, 'reservation');
    return this.tx(() => {
      const r = this.read(id);
      if (r.status !== 'active') throw new Error('Run not active');
      if (Date.now() - r.created >= r.limits.maxDurationMs) throw new Error('Deadline exceeded');
      if (r.attempts >= r.limits.maxAttempts) throw new Error('Attempt limit exceeded');
      if (maximumMicros > r.limits.maxCostMicros - r.spent - r.reserved) throw new Error('Cost limit exceeded');
      const reservation = randomUUID();
      this.db.prepare('INSERT INTO reservations(id,run_id,amount) VALUES(?,?,?)').run(reservation, id, maximumMicros);
      this.db.prepare('UPDATE runs SET reserved=reserved+?, attempts=attempts+1 WHERE id=?').run(maximumMicros, id);
      this.event(id, 'reserved', { reservation, maximumMicros }); return reservation;
    });
  }
  settle(reservation: string, actualMicros: number) {
    if (!Number.isSafeInteger(actualMicros) || actualMicros < 0) throw new Error('Invalid actual cost');
    this.tx(() => this.settleReservation(reservation, actualMicros));
  }
  private settleReservation(reservation: string, actualMicros: number) {
      const row = this.db.prepare('SELECT * FROM reservations WHERE id=?').get(reservation);
      if (!row || row.settled !== 0) throw new Error('Unknown or settled reservation');
      const amount = Number(row.amount), id = String(row.run_id);
      if (actualMicros > amount) throw new Error('Actual cost exceeds reservation; reconcile manually');
      this.db.prepare('UPDATE reservations SET settled=1 WHERE id=?').run(reservation);
      this.db.prepare('UPDATE runs SET spent=spent+?, reserved=reserved-? WHERE id=?').run(actualMicros, amount, id);
      this.event(id, 'settled', { reservation, actualMicros });
      return id;
  }
  settleUsage(reservation: string, input: unknown) {
    const usage = validateUsage(input);
    return this.tx(() => {
      const id = this.settleReservation(reservation, usage.actualMicros);
      this.db.prepare('INSERT INTO usage_records VALUES(?,?)').run(reservation, JSON.stringify(usage));
      this.event(id, 'usage-recorded', { reservation, ...usage });
      return this.usageSummary(id);
    });
  }
  usageSummary(id: string) {
    const run = this.read(id);
    const rows = this.db.prepare('SELECT u.body FROM usage_records u JOIN reservations r ON r.id=u.reservation_id WHERE r.run_id=?').all(id);
    let input = 0n, cached = 0n, output = 0n, reportedCost = 0n;
    for (const row of rows) {
      const u = validateUsage(JSON.parse(String(row.body)));
      input += BigInt(u.inputTokens); cached += BigInt(u.cachedInputTokens); output += BigInt(u.outputTokens); reportedCost += BigInt(u.actualMicros);
    }
    const settled = this.db.prepare('SELECT COUNT(*) AS count FROM reservations WHERE run_id=? AND settled=1').get(id);
    return { runId: id, reportedRecords: rows.length, unreportedSettlements: Number(settled?.count ?? 0) - rows.length, inputTokens: input.toString(), cachedInputTokens: cached.toString(), outputTokens: output.toString(), reportedCostMicros: reportedCost.toString(), totalSpentMicros: run.spent, reservedMicros: run.reserved };
  }
  /** Local diagnostic snapshot; never dispatches alerts or exposes raw evidence, paths, or event payloads. */
  operationsReport(id: string, now = Date.now()) {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid report time');
    this.db.exec('BEGIN');
    try {
      const run = this.read(id);
      const terminal = ['completed','blocked','cancelled'].includes(run.status);
      const recentTransition = this.db.prepare("SELECT time FROM events WHERE run_id=? AND kind='transition' ORDER BY seq DESC LIMIT 1").get(id);
      const elapsedMs = Math.max(0, (terminal && recentTransition ? Number(recentTransition.time) : now) - run.created);
      const remainingMs = Math.max(0, run.limits.maxDurationMs - elapsedMs);
      const remainingMicros = run.limits.maxCostMicros - run.spent - run.reserved;
      const progress = this.db.prepare('SELECT 1 FROM plans WHERE run_id=?').get(id) ? this.taskProgress(id) : null;
      const usage = this.usageSummary(id);
      const workspace = this.db.prepare('SELECT 1 FROM workspace_registrations WHERE run_id=?').get(id) ? this.workspaceStatus(id).unchanged : null;
      const review = this.db.prepare('SELECT nonce,bundle FROM review_sessions WHERE run_id=?').get(id);
      const reviewState = !review ? 'not-started' : !review.bundle ? 'pending' : verifyReview(this.plan(id), id, String(review.nonce), this.reviewerKey(id), JSON.parse(String(review.bundle))).passed ? 'passed' : 'failed';
      const release = this.db.prepare('SELECT 1 FROM release_candidates WHERE run_id=?').get(id) ? this.releaseStatus(id).decision ?? 'pending' : 'not-registered';
      const alerts: string[] = [];
      if (!terminal && remainingMs === 0) alerts.push('deadline-exceeded');
      if (run.status === 'active' && remainingMicros === 0) alerts.push('budget-exhausted');
      if (run.status === 'active' && run.attempts >= run.limits.maxAttempts) alerts.push('reservation-attempt-limit');
      if (run.reserved > 0) alerts.push('outstanding-reservations');
      if (usage.unreportedSettlements > 0) alerts.push('usage-unreported');
      if (progress?.counts.blocked) alerts.push('tasks-blocked');
      if (progress?.exhausted.length) alerts.push('task-attempt-limit');
      if (workspace === false) alerts.push('workspace-changed');
      if (reviewState === 'failed') alerts.push('review-failed');
      if (release === 'deny') alerts.push('release-denied');
      if (run.status === 'blocked') alerts.push('run-blocked');
      const events = this.db.prepare('SELECT kind,COUNT(*) AS count FROM events WHERE run_id=? GROUP BY kind ORDER BY kind').all(id).map(e => ({ kind: String(e.kind), count: Number(e.count) }));
      const report = { runId: id, status: run.status, terminal, elapsedMs, remainingMs, budget: { maximumMicros: run.limits.maxCostMicros, spentMicros: run.spent, reservedMicros: run.reserved, remainingMicros }, attempts: { reservationAttempts: run.attempts, limit: run.limits.maxAttempts }, tasks: progress ? { total: progress.total, counts: progress.counts, percentComplete: progress.percentComplete, exhausted: progress.exhausted.length } : null, usage, workspaceUnchanged: workspace, reviewState, releaseDecision: release, alerts, eventCounts: events, executionEnabled: false as const };
      this.db.exec('COMMIT');
      return report;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  events(id: string) { return this.db.prepare('SELECT seq,kind,payload,time FROM events WHERE run_id=? ORDER BY seq').all(id); }
  close() { this.db.close(); }
}
