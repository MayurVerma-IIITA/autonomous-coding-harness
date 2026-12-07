# Autonomous Coding Harness — Phase 1 foundation

This prototype implements deterministic local state, validated limits, transactional budget reservations, an event log, guarded lifecycle transitions and a pure default-deny permission decision. It deliberately has no model provider, arbitrary command execution, network tool implementation, deployment authority or autonomous security testing.

## Run

Requires Node.js 24 or later. From this folder, run `npm test` (no external dependencies). The built-in TypeScript runtime strips types; a full TypeScript compiler check and pinned dependency/toolchain configuration remain to be added. Node's SQLite support must be available.

## Financial accounting

Costs are integer micro-units of the configured currency. Reserve the maximum charge before an operation; settle once after the actual cost is known. A reservation above remaining budget is denied. Outstanding reservations survive restart and must be reconciled before completion. A provider adapter must enforce request limits and reconcile costs before production use; this local ledger alone cannot control remote billing.

## Planning and evidence checkpoint

`src/planning.ts` validates structured requirements and proposed task dependencies, checks mandatory requirement traceability, detects cycles, reports review-ready tasks, binds evidence to a plan fingerprint and revision, and rejects missing, stale, malformed or duplicate evidence. It does not execute tasks. Runs require an attached plan and pinned reviewer public key before activation. Completion requires a passing Ed25519-signed review with SHA-256-verified artifact bytes. Each review session has a new nonce; resuming active work invalidates the previous review and prevents its replay in the next review session. The signature authenticates the review under the pinned key; the reviewer still determines whether the evidence is truthful, relevant, and corresponds to the actual revision. The CLI and SQLite database must remain under trusted operator control; do not expose them to automated model/tool callers. Private keys must be kept separately from this harness.

## CLI

Run `npm run cli -- --help` for commands. Create a run using a JSON configuration with `maxCostMicros`, `maxAttempts` and `maxDurationMs`; attach the reviewed plan with `plan`; pin the independently obtained Ed25519 SPKI PEM public key using `pin-reviewer`. Use `transition` to progress through active and review. Retrieve the challenge with `challenge`, and submit a signed bundle using `review`. Inspect `status` and `events` to review saved state.

The review bundle contains exactly `payload` (a UTF-8 JSON string) and `signature` (lowercase hex encoding of its detached Ed25519 signature). Its signed body contains exactly `runId`, `nonce`, `planFingerprint` (from the challenge), `revision` (the independently verified 40- or 64-character lowercase Git hash), and `artifacts` (an array with `requirementId`, `result`, `artifactBase64`, and `artifactDigest` for each reviewed artifact). The artifact digest is the lowercase SHA-256 of the decoded bytes. Signing occurs on the independent reviewer's trusted system after examining the corresponding artifacts. The importer checks signature and supplied bytes, not the semantic truth of the test results. Sensitive artifacts must not be included; signed payloads are stored in SQLite. Earlier unsigned reviews cannot satisfy the new completion gate. Use fresh runs for the new checkpoint.

## Phase 2 advisory discovery

Before implementation, an operator can export or assemble an integration catalog snapshot and run `npm run cli -- :memory: discover examples/catalog-snapshot.json`. The example contains fictional metadata, not an installed MCP. `src/discovery.ts` checks exact schemas, relevance to declared development needs, read-only access labels, and matching approval fingerprints. Changes to catalog metadata invalidate the prior match. The report explicitly marks whether a candidate needs review, matches previously reviewed metadata, or is unsuitable. Missing categories indicate where a manual fallback may be useful. It does not connect to external systems, grant permissions, verify remote identity, install plugins, or run tools; all approval data is supplied by the trusted local operator. A documentation URL is a reference only and is never fetched. Do not include secrets or execution parameters in catalog snapshots.

## Phase 3 workspace policy

The local operator can inspect an existing project directory using `npm run cli -- :memory: inspect-workspace <absolute-parent> <relative-child> <policy.json>`. The parent must be a dedicated directory, and child components must be existing directories without symbolic links. The policy accepts exactly `network: "denied"`, `hostCredentials: false`, `productionAccess: false`, and bounded positive integer `maxDurationMs`, `maxMemoryMiB`, `maxCpuCount`. The output explicitly states that runtime isolation is not verified and execution is disabled. This is a metadata inspection and policy validation checkpoint, not a sandbox; filesystem checks are point-in-time and do not protect against concurrent changes. No project code is executed.

For persistent, run-scoped metadata, use `record-discovery <run-id> <snapshot.json>` with exactly `needs` and `catalog` (omit `approvals`). The first snapshot pins the declared categories for the run. `discovery <run-id>` returns the latest report; `approve-metadata <run-id> <entry-id> <fingerprint>` records the operator's advisory approval of a matching eligible entry. Changes or removal invalidate approvals, including if old metadata is later restored. Snapshots and approval events remain in the local database. These actions do not authorize real integrations; discovery remains a read-only planning aid.

Use `register-workspace <run-id> <parent> <child> <policy.json>` before activation to persist an inspection. The run's duration ceiling may not be exceeded, and a registration cannot be overwritten. `workspace-status <run-id>` reports whether the registered directory's canonical path and device/inode still match. These identity values are point-in-time metadata and are not a guarantee against substitution, symlink races or shared filesystem access. Existing runs remain compatible without registration. This module does not create workspaces, execute code, or enforce runtime isolation.

### Isolation backend assessment

Run `npm run cli -- :memory: assess-isolation examples/isolation-assessment.json` to identify missing control documentation. The example intentionally has no observations. Supported candidate categories are local container, disposable VM and managed isolated worker. Independently reviewed observations require a digest reference and explicit pass/fail status; unverified observations are reported as missing. All nine controls must be documented as passing before the report marks its documentation complete. The importer cannot verify the evidence merely from a digest, does not contact a backend, and always reports runtime isolation unverified and execution disabled. Backend selection and validation remain operator decisions.

### Containerized harness tests

For routine validation of this repository's own test suite, Docker Desktop with Linux containers can build a dedicated test image. The build context is restricted to the harness source, package metadata and test fixtures; no host filesystem mounts or credentials are passed into the test container. The Node image is pinned to the digest observed in the first successful Docker build. Review and update the pin periodically.

```powershell
docker build --network none -f Dockerfile.test -t ach-test .
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges=true --user 1000:1000 --memory 512m --cpus 2 --pids-limit 128 --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 ach-test
```

These commands run only the fixed harness test suite. They are not an arbitrary-project execution adapter or a complete isolation attestation. Record the test output from the actual Docker environment before claiming container compatibility.

Validation baseline: on 6 December 2026 the operator reported 19/19 tests passing natively on Windows and then 19/19 under Docker Desktop (WSL2, Linux containers) with the restricted test command. This confirms compatibility of the harness test suite with that configuration, not every isolation control or unsupported workload. The GitHub Actions workflow defines recurring native Windows/Linux and restricted container checks using hosted runners and read-only repository permissions.

## Project verification profiles

Select `web`, `api`, or `cli` using `preview-profile <profile> <plan.json>` to review mandatory baseline and project-specific quality requirements. Use `profile-plan <run-id> <profile> <plan.json>` to attach the expanded reviewed plan to a new run. Original requirements are preserved and six additional mandatory quality requirements are bound to the plan fingerprint. They require independent signed evidence before completion. The profiles define review criteria, not commands or automated tests; project-specific performance targets and acceptance rubrics must be agreed separately. Existing plain plans remain supported.

## Controlled task lifecycle

`progress <run-id>` reports task counts, completion percentage, ready task IDs, exhausted tasks, and each task's attempts and evidence reference. Use `task <run-id> <task-id> <start|block|reopen>` to record operator decisions. Tasks begin pending; a task can start only while its run is active, its dependencies have completed with evidence, the run deadline has not passed, no other task is in progress, and its attempt count is below `maxAttempts`. This is a per-task start limit distinct from the run-level cost-reservation attempt limit. An exhausted task cannot be reopened. Completed tasks cannot be modified individually.

Use `complete-task <run-id> <task-id> <evidence.json>` with exactly `revision`, `artifactBase64` and `artifactDigest`. The importer verifies the decoded bytes against the SHA-256 digest and persists only the revision and digest metadata. The trusted operator retains the actual artifact and must establish its relevance and provenance; byte integrity alone does not prove correctness. Every successful transition and evidence reference is audited. Entering review requires all tracked tasks to have completion evidence; returning to active from review resets every task to pending, discards current evidence, invalidates the signed review, and retains attempts. The separate signed review gate remains mandatory. For older runs with pre-existing unverified task completions, start a fresh reviewed run rather than treating them as evidence. No task transition executes code.

## Context management

`context <run-id> <context-input.json>` creates a compact, offline packet for a task in the attached plan. Input fields are `taskId`, `revision`, `maxBytes` and `snippets`; each operator-supplied snippet has `id`, `revision`, `requirementIds`, `required` and `content`. The packet retains the task, its relevant requirements and plan fingerprint, excludes irrelevant or stale optional references, deduplicates matching content, and includes required references before optional ones. Required stale or oversized material blocks the packet instead of being silently discarded. Reference text is labeled untrusted data; it is never executed or interpreted as instruction authority. The byte budget applies to compact JSON serialization of the packet, not the pretty-printed CLI report, and is not a provider token count. No network retrieval, model call, durable storage of snippet content, or credential transfer is performed. The operator must independently establish the provenance and suitability of the supplied material.

## Usage accounting and benchmark

`reserve-cost <run-id> <maximum-micros>` records an advance cost reservation. `settle-usage <reservation-id> <usage.json>` records operator-supplied provider and model labels, `inputTokens`, `cachedInputTokens` (a subset of input), `outputTokens` and `actualMicros` atomically with settlement. `usage <run-id>` reports tokens and costs, separating settlements with no usage report from reported usage. Use one consistent currency for all costs in a run. These are operator-imported figures, not verified invoices, live model calls or remote billing enforcement.

`benchmark <paired-results.json>` compares operator-supplied matched tasks in a single `currency`. Each pair has `taskId`, `criteriaFingerprint`, `baseline` and `optimized`; both outcomes have `passed` and `costMicros`. It retains failed-task costs and reports regressions. The proposed 30% median savings target is met only with at least 20 comparable successful pairs and no regressions. Results depend on truthful, quality-matched inputs; synthetic fixtures are not production benchmark results.

## Advisory model selection

`recommend-model <run-id> <model-catalog.json>` compares operator-supplied model metadata against the active run's remaining cost budget. The input has `kind` (`documentation`, `routine-feature`, `architecture`, `independent-review`), `complexity` (`low`, `medium`, `high`), `inputTokens`, `outputTokens`, and `catalog`. Each catalog entry supplies an `id`, `tier` (`economy`, `standard`, `advanced`), `approved` flag, `contextTokens`, `maxOutputTokens`, `inputMicrosPerMillion` and `outputMicrosPerMillion` in the same currency as the run ledger. The selector ranks eligible models by estimated cost, never downgrades the declared minimum quality tier, and returns no recommendation if the approved options cannot meet capacity or budget. Rates, tiers, approval labels and token estimates require independent operator verification. The calculation excludes assumed cache discounts and is not a provider quote or reservation. No provider is contacted and the output never executes a task. Existing mandatory review gates remain unchanged.

## Release review lifecycle

Before activation, `pin-release-approver <run-id> <public-key.pem>` records a separate Ed25519 public key for the trusted release decision-maker. The key cannot equal the implementation reviewer's key. After a completed run with a passing signed review, `register-release <run-id> <manifest.json>` records exactly `revision`, `artifactDigest`, `stagingDigest`, `rollbackDigest` and `monitoringDigest`. The revision must match the signed review, and each digest is an operator-supplied reference to material the release approver independently checks. The immutable candidate has its own fingerprint. `release-status <run-id>` retrieves it.

`release-approval <run-id> <signed-approval.json>` accepts a detached Ed25519 signature over a JSON payload with exactly `purpose: "release-review-v1"`, `runId`, `candidateFingerprint`, and `decision` (`approve` or `deny`). The envelope uses the same `payload` and lowercase hex `signature` structure as the implementation review. The decision is immutable and does not trigger a deployment or confer runtime access. Separate keys support separation of duties but the operator must ensure independent custody. Actual staging checks, rollback rehearsals, artifact verification and monitoring are performed separately; this module records approval only.

## Operational monitoring

`operations <run-id>` produces a local, consistent read-only snapshot of task progress, budget and deadline utilization, usage accounting, workspace identity status, review and release decisions, and aggregate audit event counts. Diagnostic flags identify blocked or exhausted tasks, expired deadlines, outstanding reservations, unreported usage, changed workspaces, failed reviews and denied releases. It omits raw evidence, project paths and event payloads. It does not dispatch alerts, modify run state, connect to a monitoring service, or imply application-level health. Actual deployed-application telemetry is not implemented.

## End-to-end validation

The integration suite covers the local workflow for web, API and CLI profiles, including recovery after reopening the database and proof that incomplete review evidence prevents completion. See [pilot validation protocol](docs/pilot.md) for the proposed real-project benchmark. Synthetic test fixtures verify controller behavior and are not live coding, cost or deployment results.

## Next phase

Add project-specific evidence collection, access controls protecting the state database, reviewer key lifecycle and independent evidence retention. Validate an execution environment and approved tool integration before adding external operations. No production-readiness claim is made for this prototype.
