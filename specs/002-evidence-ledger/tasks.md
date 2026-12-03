---
description: "Task list for 002-evidence-ledger"
---

# Tasks: Versioned, Tenant-Isolated Evidence Ledger

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #2

**Tests**: Required (constitution VI). Each test task is written first and must fail before its implementation task.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [ ] T001 Add `pg` to `package.json` and a `postgres:16` service plus `ARCHINTEL_PG_URL` to `.github/workflows/ci.yml`
- [ ] T002 [P] Create `src/ledger/` with empty `port.ts`, `schema.sql`, `rls.sql`, `sqlite.ts`, `pg.ts`, `migrate.ts`

## Phase 2: Foundational

- [ ] T003 Define the `Ledger` interface in `src/ledger/port.ts` from `docs/data-and-api-contracts.md` records (ordered reads, idempotent puts)
- [ ] T004 Write portable DDL with `(tenant, id)` keys, idempotency unique key and immutability triggers in `src/ledger/schema.sql`
- [ ] T005 Write a parameterized contract suite in `tests/ledger.contract.test.ts` that runs against both implementations (fails: no implementations yet)

**Checkpoint**: contract suite exists and fails.

## Phase 3: User Story 1 - Durable, immutable evidence (P1) 🎯 MVP

**Goal**: Ingest once, restart, same packet.

- [ ] T006 [US1] Test: duplicate `putRevision` changes zero rows; update of revision bytes is rejected (`tests/ledger.contract.test.ts`)
- [ ] T007 [US1] Implement `LocalLedger` (file per tenant) in `src/ledger/sqlite.ts`
- [ ] T008 [US1] Implement `PgLedger` (transaction-scoped `SET LOCAL app.tenant`) in `src/ledger/pg.ts`
- [ ] T009 [US1] Switch `src/ingest.ts` to write through `Ledger`; keep `Corpus` as a read projection for `authorizedView`
- [ ] T010 [US1] Test: ingest → close → reopen → packet is byte-identical to the in-memory M1 packet (`tests/ledger.contract.test.ts`)
- [ ] T011 [US1] Run `tests/m1.test.ts` and `tests/proofmesh-contract.test.ts` with `LocalLedger`; all 22 pass

## Phase 4: User Story 2 - Tenant isolation (P1)

- [ ] T012 [P] [US2] Add a second fixture tenant `t2` with colliding native IDs in `fixtures/checkout/tenants.json`
- [ ] T013 [US2] Test: t1 query output equals a world without t2; zero t2 rows (`tests/ledger.isolation.test.ts`)
- [ ] T014 [US2] Write roles and `FORCE ROW LEVEL SECURITY` policies in `src/ledger/rls.sql`; query role has no ownership or `BYPASSRLS`
- [ ] T015 [US2] Test bypass attempts: no tenant setting, direct `SELECT` as query role, `SET ROLE` to owner → zero rows or refusal (`tests/ledger.isolation.test.ts`)
- [ ] T016 [US2] Record the direct-index bypass review in `specs/002-evidence-ledger/bypass-review.md`

## Phase 5: User Story 3 - Snapshots and lineage (P2)

- [ ] T017 [US3] Test: snapshot manifest unchanged after later revisions; claim lineage returns spans, premises and transform version (`tests/ledger.contract.test.ts`)
- [ ] T018 [US3] Implement `putDerivation`/`lineage(id)` and snapshot manifests in both ledgers
- [ ] T019 [US3] Test and implement `redacted_since_capture` marking without exposing what was removed

## Phase 6: Polish

- [ ] T020 [P] Additive migration runner and golden-fixture compatibility test in `src/ledger/migrate.ts`, `tests/ledger.migrate.test.ts`
- [ ] T021 [P] Update `README.md` (ledger modes) and `docs/traceability.md` rows R1/R3/R7 with evidence
- [ ] T022 Close issue #2 with CI run link

## Dependencies

Phase 2 blocks all stories. US1 before US2 (implementations needed). US3 after US1. Features 003–006 depend on US1.
