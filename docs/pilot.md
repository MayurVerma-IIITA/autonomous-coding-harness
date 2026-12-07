# Pilot validation protocol

## Current verified scope

The integration tests exercise the local, operator-controlled lifecycle with synthetic web, API and CLI requirements. They cover catalog metadata review, workspace registration, context filtering, advisory model selection, accounting, task state recovery, signed evidence, immutable release records and operational diagnostics. They do not implement or measure live generation, external MCP calls, deployment or production application behavior.

## Reference tasks for a real pilot

| Project type | Reference task | Acceptance criteria to agree before the run |
|---|---|---|
| Web | Add a responsive product catalog view | Known sample data renders accurately; navigation, accessibility and responsive behavior meet a written rubric |
| API | Add an authorized read-only catalog endpoint to a reference application | Agreed response schema, error handling, data correctness and latency budget |
| CLI | Add a help command and validation for a small local utility | Documented output, correct exit codes and passing Windows/Linux tests |

Select owned reference projects and freeze the requirements, allowed scope, dependency versions, environment and acceptance rubric before any trial. Use the same task and starting revision for the conventional and harness-assisted variants. Independently review all outcomes using the same mandatory criteria. Record failures and blocked attempts rather than deleting them from the dataset.

## Measurement

Collect at least 20 distinct matched task pairs. For each, record the criteria fingerprint, complete cost in one currency, usage availability, elapsed time, and independent pass/fail decision. Record uncertainty when provider billing or timing is unavailable. Supply complete paired outcomes to the existing `benchmark` command. Compare median savings only among matching successful pairs and report all failure costs and quality regressions separately. The proposed target is 30% median savings with no quality regression; no achieved savings are claimed until real evidence is collected.

## Remaining prerequisites

- Agree on the authorized reference repositories and the exact development scope.
- Establish an approved development interface for real software changes and independent verification, with bounded human review.
- Validate actual isolation and operator access controls for the selected environment.
- Collect real usage and test evidence; do not use synthetic fixtures as production data.
