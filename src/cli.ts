import { readFileSync, statSync } from 'node:fs';
import { RunStore } from './core.ts';
import type { Status, TaskAction } from './core.ts';
import { discoveryReport } from './discovery.ts';
import { inspectWorkspace } from './workspace.ts';
import { assessIsolation } from './isolation.ts';
import { profilePlan } from './profiles.ts';
import { buildContextPacket } from './context.ts';
import { compareBenchmark } from './usage.ts';
import { recommendModel } from './routing.ts';

function jsonFile(path: string) {
  const s = statSync(path);
  if (!s.isFile() || s.size > 1024 * 1024) throw new Error('Expected JSON file up to 1 MiB');
  return JSON.parse(readFileSync(path, 'utf8'));
}

const usage = `Operator CLI (local only):
  npm run cli -- <db> create <limits.json>
  npm run cli -- <db> plan <run-id> <plan.json>
  npm run cli -- <db> profile-plan <run-id> <web|api|cli> <plan.json>
  npm run cli -- <db> preview-profile <web|api|cli> <plan.json>
  npm run cli -- <db> pin-reviewer <run-id> <public-key.pem>
  npm run cli -- <db> pin-release-approver <run-id> <public-key.pem>
  npm run cli -- <db> register-release <run-id> <manifest.json>
  npm run cli -- <db> release-status <run-id>
  npm run cli -- <db> release-approval <run-id> <signed-approval.json>
  npm run cli -- <db> challenge <run-id>
  npm run cli -- <db> status <run-id>
  npm run cli -- <db> transition <run-id> <active|review|blocked|cancelled|completed>
  npm run cli -- <db> review <run-id> <signed-bundle.json>
  npm run cli -- <db> discover <catalog-snapshot.json>  (no database access)
  npm run cli -- <db> record-discovery <run-id> <snapshot.json>
  npm run cli -- <db> discovery <run-id>
  npm run cli -- <db> approve-metadata <run-id> <entry-id> <fingerprint>
  npm run cli -- <db> inspect-workspace <parent> <child> <policy.json>  (no database access)
  npm run cli -- <db> register-workspace <run-id> <parent> <child> <policy.json>
  npm run cli -- <db> workspace-status <run-id>
  npm run cli -- <db> progress <run-id>
  npm run cli -- <db> task <run-id> <task-id> <start|block|reopen>
  npm run cli -- <db> complete-task <run-id> <task-id> <evidence.json>
  npm run cli -- <db> context <run-id> <context-input.json>
  npm run cli -- <db> reserve-cost <run-id> <maximum-micros>
  npm run cli -- <db> settle-usage <reservation-id> <usage.json>
  npm run cli -- <db> usage <run-id>
  npm run cli -- <db> operations <run-id>
  npm run cli -- <db> benchmark <paired-results.json>  (no database access)
  npm run cli -- <db> recommend-model <run-id> <model-catalog.json>
  npm run cli -- <db> assess-isolation <assessment.json>  (no database access)
  npm run cli -- <db> events <run-id>`;

function main(argv: string[]) {
  const [db, command, ...args] = argv;
  if (!db || !command || db === '--help') { console.log(usage); return; }
  const argc: Record<string, number> = { create: 1, plan: 2, 'profile-plan': 3, 'preview-profile': 2, 'pin-reviewer': 2, 'pin-release-approver': 2, 'register-release': 2, 'release-status': 1, 'release-approval': 2, challenge: 1, status: 1, transition: 2, review: 2, events: 1, discover: 1, 'record-discovery': 2, discovery: 1, 'approve-metadata': 3, 'inspect-workspace': 3, 'register-workspace': 4, 'workspace-status': 1, 'assess-isolation': 1, progress: 1, task: 3, 'complete-task': 3, context: 2, 'reserve-cost': 2, 'settle-usage': 2, usage: 1, operations: 1, benchmark: 1, 'recommend-model': 2 };
  if (!Object.hasOwn(argc, command) || args.length !== argc[command]) throw new Error(usage);
  if (command === 'discover') { console.log(JSON.stringify(discoveryReport(jsonFile(args[0])), null, 2)); return; }
  if (command === 'inspect-workspace') { console.log(JSON.stringify(inspectWorkspace(args[0], args[1], jsonFile(args[2])), null, 2)); return; }
  if (command === 'assess-isolation') { console.log(JSON.stringify(assessIsolation(jsonFile(args[0])), null, 2)); return; }
  if (command === 'preview-profile') { console.log(JSON.stringify(profilePlan(args[0], jsonFile(args[1])), null, 2)); return; }
  if (command === 'benchmark') { console.log(JSON.stringify(compareBenchmark(jsonFile(args[0])), null, 2)); return; }
  const store = new RunStore(db);
  try {
    let result: unknown;
    switch (command) {
      case 'create': result = { id: store.create(jsonFile(args[0])) }; break;
      case 'plan': result = store.attachPlan(args[0], jsonFile(args[1])); break;
      case 'profile-plan': result = store.attachProfilePlan(args[0], args[1], jsonFile(args[2])); break;
      case 'pin-reviewer':
        if (!statSync(args[1]).isFile() || statSync(args[1]).size > 2048) throw new Error('Invalid key file');
        store.pinReviewer(args[0], readFileSync(args[1], 'utf8')); result = { pinned: true }; break;
      case 'pin-release-approver':
        if (!statSync(args[1]).isFile() || statSync(args[1]).size > 2048) throw new Error('Invalid key file');
        store.pinReleaseApprover(args[0], readFileSync(args[1], 'utf8')); result = { pinned: true }; break;
      case 'register-release': result = store.registerRelease(args[0], jsonFile(args[1])); break;
      case 'release-status': result = store.releaseStatus(args[0]); break;
      case 'release-approval': result = store.recordReleaseApproval(args[0], jsonFile(args[1])); break;
      case 'challenge': result = store.reviewChallenge(args[0]); break;
      case 'status': result = store.read(args[0]); break;
      case 'progress': result = store.taskProgress(args[0]); break;
      case 'context': result = buildContextPacket(store.plan(args[0]), jsonFile(args[1])); break;
      case 'reserve-cost':
        if (!/^[0-9]+$/.test(args[1])) throw new Error('Expected integer micro-units');
        result = { reservationId: store.reserve(args[0], Number(args[1])) }; break;
      case 'settle-usage': result = store.settleUsage(args[0], jsonFile(args[1])); break;
      case 'usage': result = store.usageSummary(args[0]); break;
      case 'operations': result = store.operationsReport(args[0]); break;
      case 'recommend-model': {
        const run = store.read(args[0]);
        if (run.status !== 'active') throw new Error('Run not active');
        result = recommendModel(jsonFile(args[1]), run.limits.maxCostMicros - run.spent - run.reserved); break;
      }
      case 'task':
        if (!['start','block','reopen'].includes(args[2])) throw new Error('Invalid task action');
        result = store.updateTask(args[0], args[1], args[2] as TaskAction); break;
      case 'complete-task': result = store.updateTask(args[0], args[1], 'complete', jsonFile(args[2])); break;
      case 'events': result = store.events(args[0]); break;
      case 'record-discovery': result = store.recordDiscovery(args[0], jsonFile(args[1])); break;
      case 'discovery': result = store.discovery(args[0]); break;
      case 'register-workspace': result = store.registerWorkspace(args[0], args[1], args[2], jsonFile(args[3])); break;
      case 'workspace-status': result = store.workspaceStatus(args[0]); break;
      case 'approve-metadata': result = store.approveDiscoveryMetadata(args[0], args[1], args[2]); break;
      case 'transition':
        if (!['active','review','blocked','cancelled','completed'].includes(args[1])) throw new Error('Invalid target state');
        store.transition(args[0], args[1] as Status); result = store.read(args[0]); break;
      case 'review':
        result = store.recordReview(args[0], jsonFile(args[1])); break;
    }
    console.log(JSON.stringify(result, null, 2));
  } finally { store.close(); }
}

try { main(process.argv.slice(2)); } catch (e) { console.error(e instanceof Error ? e.message : 'Unknown error'); process.exitCode = 1; }
