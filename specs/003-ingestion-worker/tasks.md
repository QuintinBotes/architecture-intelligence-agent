---
description: "Task list for 003-ingestion-worker"
---

# Tasks: Resumable Ingestion Worker

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #3 · **Depends on**: #2 (US1)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [ ] T001 Add `job`, `quarantine`, `coverage` tables to `src/ledger/schema.sql` with an additive migration
- [ ] T002 [P] Create `src/connectors/port.ts` with the connector port types from `docs/ingestion-spec.md`

## Phase 2: Foundational

- [ ] T003 Implement `src/connectors/fixture.ts` over `src/sources/git.ts` and `src/sources/wiki-export.ts`, with a fault plan (429+Retry-After, timeout, 403, malformed, oversize, truncated tree)
- [ ] T004 [P] Implement `src/worker/retry.ts` (≤5 attempts, exponential backoff, seeded jitter, Retry-After) with unit tests in `tests/worker.retry.test.ts`

## Phase 3: User Story 1 - Crash-safe backfill (P1) 🎯 MVP

- [ ] T005 [US1] Test: kill the worker at each named checkpoint; ledger equals the uninterrupted run (`tests/worker.crash.test.ts`)
- [ ] T006 [US1] Test: same batch twice → one head per item; stale older event after newer → newer head kept
- [ ] T007 [US1] Implement the job loop with atomic page commit in `src/worker/worker.ts`
- [ ] T008 [US1] Add `archintel worker run --scope <id>` to `src/cli.ts`; add both commands to the allowlist test

## Phase 4: User Story 2 - Incremental sync and changes (P1)

- [ ] T009 [US2] Test: edit → new revision, derived claims recomputed; wiki rename keeps identity; Git rename is a reviewed link; move across scopes re-decides permission (`tests/worker.changes.test.ts`)
- [ ] T010 [US2] Implement `changes` handling and claim invalidation in `src/worker/worker.ts`
- [ ] T011 [US2] Test and implement `src/worker/reconcile.ts`: missing on complete scan → hidden pending; partial scan never deletes

## Phase 5: User Story 3 - Bounded failure (P2)

- [ ] T012 [US3] Test: 429 path honors Retry-After, ≤5 attempts, then quarantine of that item only, coverage partial (`tests/worker.faults.test.ts`)
- [ ] T013 [US3] Test: 403 is never retried with other credentials; item hidden and invalidated, not deleted
- [ ] T014 [US3] Test: expired cursor restarts from last durable watermark; oversize/malformed quarantined, not truncated
- [ ] T015 [US3] Implement quarantine, coverage publication and revocation-first lease ordering

## Phase 6: Polish

- [ ] T016 [P] Document worker operation in `README.md`; update `docs/traceability.md` R1/R9 with evidence
- [ ] T017 Close issue #3 with CI run link

## Dependencies

T001–T004 block stories. US1 → US2 → US3 share `worker.ts`, so run sequentially.
