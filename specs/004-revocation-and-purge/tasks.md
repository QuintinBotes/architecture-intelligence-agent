---
description: "Task list for 004-revocation-and-purge"
---

# Tasks: Revocation, Deletion, Lineage Purge and Backup Fencing

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #4 · **Depends on**: #2, #3, #5

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [x] T001 Add `tombstone`, `purge_job`, `restore_fence` tables (appended to `TABLES` in `src/ledger/schema.ts`; `CREATE TABLE IF NOT EXISTS`, no version bump) and the PostgreSQL purge role in `src/ledger/pg.ts`
- [x] T002 [P] Create `src/purge/` modules per plan

## Phase 2: Foundational

- [x] T003 Implement `src/purge/lineage.ts`: from an item to every derived row (spans, claims and their edges, snapshots, derivations, entities, dead letters); export staging is swept in `purge.ts`
- [x] T004 Implement `src/purge/tombstone.ts` (since #164 `src/ledger/tombstone.ts`) with ledger row + append-only log file; test that it holds no private text (`tests/purge.delete.test.ts`)

## Phase 3: User Story 1 - Immediate denial on revoke (P1) 🎯 MVP

- [x] T005 [US1] Test: revoke group → next request has no content/count/hint from scope; other principal unchanged (`tests/purge.revoke.test.ts`)
- [x] T006 [US1] Test: revoke during request → recompute or abstain (`tests/purge.revoke.test.ts`, extends the M1 revocation test)
- [x] T007 [US1] Epoch bump (already in `FixtureAuthority`), in-flight request recompute (already in `reviewPacket`), worker removals applied before content, managed-output invalidation by epoch (`sweepOutputs` in `src/purge/purge.ts`, provenance marker in `src/demo.ts`)

## Phase 4: User Story 2 - Deletion purges derived state (P1)

- [x] T008 [US2] Test: delete → unservable immediately; after purge job, inventory finds no derived trace (`tests/purge.delete.test.ts`)
- [x] T009 [US2] Implement hide-now and the purge job with inventory verification in `src/purge/purge.ts`
- [x] T010 [US2] Test: shared evidence → only claims whose premises all survive are kept, none invented (`tests/purge.delete.test.ts`)
- [x] T011 [US2] Test: 403/ambiguous 404 hides but records no deletion tombstone (`tests/purge.delete.test.ts`)

## Phase 5: User Story 3 - Restore is fenced (P1)

- [x] T012 [US3] Test: backup → delete → restore older copy → serves nothing until replay; then T07/T12/T13 pass and it opens (`tests/purge.restore.test.ts`)
- [x] T013 [US3] Implement `src/purge/restore.ts` fence state machine (fenced → replaying → verified → open)
- [x] T014 [US3] Test: hidden present vs absent after purge is byte-identical (`tests/purge.noninterference.test.ts`)

## Phase 6: Polish

- [x] T015 [P] Write the deletion/access-incident and backup/restore runbook sections in `docs/operations.md` referencing these commands
- [x] T016 [P] Update `docs/traceability.md` R7/R9 with evidence; close issue #4 (by the PR)

## Phase 7: Findings from earlier features

- [x] T017 Audit retention: the purge job deletes `audit_event` rows past `retainUntil` (`tests/purge.delete.test.ts`)
- [x] T018 Moved scope: `item.parents` is the current scope, moved forward with the head, so a moved page gets a fresh decision (`tests/worker.changes.test.ts`)
- [x] T019 No re-ingest of a tombstoned revision; a revision authored after the delete is a new life (`tests/purge.delete.test.ts`)

## Dependencies

T003–T004 block stories. US1 needs the broker epoch (#5). US3 needs US2.
