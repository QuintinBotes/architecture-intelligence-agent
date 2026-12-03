---
description: "Task list for 003-ingestion-worker"
---

# Tasks: Resumable Ingestion Worker

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #3 · **Depends on**: #2 (US1)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [x] T001 Add `job`, `quarantine`, `coverage` tables to `TABLES` in `src/ledger/schema.ts` (additive: the existing idempotent DDL creates them; `SCHEMA_VERSION` unchanged); `Ledger.commit` and `Ledger.state` in both implementations
- [x] T002 [P] Create `src/connectors/port.ts` with the connector port types from `docs/ingestion-spec.md`

## Phase 2: Foundational

- [x] T003 Implement `src/connectors/fixture.ts` over `src/sources/git.ts` and `src/sources/wiki-export.ts`, with a fault plan (429+Retry-After, timeout, 403, malformed, oversize, truncated tree, expired cursor)
- [x] T004 [P] Implement `src/worker/retry.ts` (≤5 attempts, exponential backoff, seeded jitter, Retry-After) with unit tests in `tests/worker.retry.test.ts`

## Phase 3: User Story 1 - Crash-safe backfill (P1) 🎯 MVP

- [x] T005 [US1] Test: kill the worker at each named checkpoint; ledger equals the uninterrupted run (`tests/worker.crash.test.ts`)
- [x] T006 [US1] Test: same batch twice → one head per item; stale older event after newer → newer head kept
- [x] T007 [US1] Implement the job loop with atomic page commit in `src/worker/worker.ts`; atomic commit also tested on both ledgers in `tests/ledger.test.ts`
- [x] T008 [US1] Add `archintel worker run --ledger <loc> --scope <id> [--fixture <dir>] [--phase …]` to `src/cli.ts`; the worker runs no new subprocess commands (same git plumbing), so the allowlist test is unchanged

## Phase 4: User Story 2 - Incremental sync and changes (P1)

- [x] T009 [US2] Test: edit → new revision, derived claims recomputed; wiki rename keeps identity; Git rename is a reviewed link; move across scopes re-decides permission (`tests/worker.changes.test.ts`). A move hides the item until a fresh decision because item parents are immutable
- [x] T010 [US2] Implement `changes` handling and claim invalidation in `src/worker/worker.ts`: heads move forward only, and wiki claims and target rules are recomputed per revision. Git code facts (Proofmesh) stay in `ingest-fixture`
- [x] T011 [US2] Test and implement reconciliation in `src/worker/worker.ts` (no separate `reconcile.ts`): missing on complete scan → hidden pending; partial scan never deletes

## Phase 5: User Story 3 - Bounded failure (P2)

- [x] T012 [US3] Test: 429 path honors Retry-After, ≤5 attempts, then quarantine of that item only, coverage partial (`tests/worker.faults.test.ts`)
- [x] T013 [US3] Test: 403 is never retried with other credentials; item hidden and invalidated, not deleted
- [x] T014 [US3] Test: expired cursor restarts from last durable watermark; oversize/malformed quarantined, not truncated
- [x] T015 [US3] Implement quarantine, coverage publication and revocation-first lease ordering

## Phase 6: Polish

- [x] T016 [P] Document worker operation in `README.md`; update `docs/traceability.md` R1/R9 with evidence
- [ ] T017 Close issue #3 with CI run link

## Dependencies

T001–T004 block stories. US1 → US2 → US3 share `worker.ts`, so run sequentially.
