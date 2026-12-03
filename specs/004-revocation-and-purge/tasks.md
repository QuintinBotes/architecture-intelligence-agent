---
description: "Task list for 004-revocation-and-purge"
---

# Tasks: Revocation, Deletion, Lineage Purge and Backup Fencing

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #4 · **Depends on**: #2, #3, #5

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [ ] T001 Add `tombstone`, `purge_job`, `restore_fence` tables via additive migration in `src/ledger/schema.sql`
- [ ] T002 [P] Create `src/purge/` modules (empty) per plan

## Phase 2: Foundational

- [ ] T003 Implement `src/purge/lineage.ts`: from an item to every derived row (spans, claims, edges, snapshots, derivations, export staging)
- [ ] T004 Implement `src/purge/tombstone.ts` with ledger row + append-only log file; test that it holds no private text (`tests/purge.delete.test.ts`)

## Phase 3: User Story 1 - Immediate denial on revoke (P1) 🎯 MVP

- [ ] T005 [US1] Test: revoke group → next request has no content/count/hint from scope; other principal unchanged (`tests/purge.revoke.test.ts`)
- [ ] T006 [US1] Test: revoke during request → recompute or abstain (extends M1 revocation test)
- [ ] T007 [US1] Implement epoch bump, job invalidation and managed-output invalidation in `src/authz.ts` and `src/worker/worker.ts`

## Phase 4: User Story 2 - Deletion purges derived state (P1)

- [ ] T008 [US2] Test: delete → unservable immediately; after purge job, inventory finds no derived trace (`tests/purge.delete.test.ts`)
- [ ] T009 [US2] Implement hide-now and the purge job with inventory verification in `src/purge/purge.ts`
- [ ] T010 [US2] Test: shared evidence → claims rebuilt from still-authorized premises only
- [ ] T011 [US2] Test: 403/ambiguous 404 hides but records no deletion tombstone

## Phase 5: User Story 3 - Restore is fenced (P1)

- [ ] T012 [US3] Test: backup → delete → restore older copy → serves nothing until replay; then T07/T12/T13 pass and it opens (`tests/purge.restore.test.ts`)
- [ ] T013 [US3] Implement `src/purge/restore.ts` fence state machine (fenced → replaying → verified → open)
- [ ] T014 [US3] Test: hidden present vs absent after purge is byte-identical (`tests/purge.noninterference.test.ts`)

## Phase 6: Polish

- [ ] T015 [P] Write the deletion/access-incident and backup/restore runbook sections in `docs/operations.md` referencing these commands
- [ ] T016 [P] Update `docs/traceability.md` R7/R9 with evidence; close issue #4

## Dependencies

T003–T004 block stories. US1 needs the broker epoch (#5). US3 needs US2.
