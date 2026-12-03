# Implementation Plan: Versioned, Tenant-Isolated Evidence Ledger

**Branch**: `002-evidence-ledger` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #2

**Input**: Feature specification from `/specs/002-evidence-ledger/spec.md`

## Summary

Replace the in-memory `Corpus` (`src/model.ts`) with a `Ledger` port that has two implementations
running the same schema: local mode on the runtime's embedded `node:sqlite` (tests, demo) with **one
database file per tenant**, and server mode on PostgreSQL with row-level security and a non-owner
query role. Ingest writes through the port idempotently; `authorizedView` and the packet pipeline
read through it. M1 tests must pass unchanged against both modes.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping, no build step), as ADR-011.
**Primary Dependencies**: `node:sqlite` (built in); `pg` for server mode only (the one new dependency; no ORM).
**Storage**: SQLite file per tenant (local); PostgreSQL 16+ with RLS (server).
**Testing**: `node:test`. Server-mode suite runs in CI against a PostgreSQL service container (`ARCHINTEL_PG_URL`); it is required in CI, not optional.
**Target Platform**: Linux container (server), macOS/Linux developer machines (local).
**Project Type**: CLI plus library (service arrives in feature 015).
**Performance Goals**: Test envelope from `docs/operations.md`: 50,000 revisions, 200,000 spans per tenant without schema change.
**Constraints**: Immutable revisions and spans; idempotent writes; tenant isolation that survives bypass of application filters.
**Scale/Scope**: Records in `docs/data-and-api-contracts.md`, plus `derivation`.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Ledger is internal; no upstream writes | Pass |
| II Evidence first | No edge/claim without spans or premises (FK + check) | Pass by design |
| III Authorize first | Isolation is defense in depth; source checks stay in the broker (005) | Pass |
| IV No egress | No network beyond the DB socket | Pass |
| V Deterministic | Derived IDs (`hid`), stable ordering in every read query | Pass |
| VI Test first | Port contract suite written first, run against both modes | Pass |
| VII Reuse upstream | Proofmesh export imported as today | Pass |
| VIII Simplicity | One schema, no ORM; one added dependency, justified below | Pass with note |

## Project Structure

### Documentation (this feature)

```text
specs/002-evidence-ledger/
├── spec.md
├── plan.md        # this file
├── tasks.md
└── checklists/requirements.md
```

### Source Code (repository root)

```text
src/ledger/
├── port.ts          # Ledger interface: putRevision, putSpan, putClaim, putSnapshot, putDerivation, read* (ordered)
├── schema.sql       # portable DDL (sqlite + postgres subset); immutability triggers
├── rls.sql          # postgres-only: roles, ENABLE/FORCE ROW LEVEL SECURITY, tenant policies
├── sqlite.ts        # LocalLedger: one file per tenant under a data dir
├── pg.ts            # PgLedger: SET LOCAL app.tenant per transaction, query role only
└── migrate.ts       # additive migrations + golden-fixture compatibility check
src/ingest.ts        # writes via Ledger instead of building Corpus in memory
src/authz.ts         # authorizedView reads via Ledger
tests/ledger.contract.test.ts   # one suite, parameterized over both implementations
tests/ledger.isolation.test.ts  # two tenants, colliding native IDs, bypass attempts
tests/m1.test.ts                # unchanged; runs with LocalLedger
```

**Structure Decision**: Single project; new `src/ledger/` module behind a port, matching the existing `sources/`, `extract/` layout.

## Design Notes

- **Identity**: primary keys are `(tenant, id)`; `id` stays `hid(...)`. Unique `(tenant, instance, native_id)` for items; idempotency key `(tenant, instance, item, revision, parser_version, policy_version)` with `INSERT … ON CONFLICT DO NOTHING`.
- **Immutability**: `BEFORE UPDATE` triggers reject changes to `revision` and `span` except setting `purged_at` and clearing body (feature 004).
- **Isolation**: local mode isolates by file (a principal's request opens only its tenant's file). Server mode: `FORCE ROW LEVEL SECURITY`, policy `tenant = current_setting('app.tenant')`, query role without `BYPASSRLS` or ownership; missing setting → zero rows.
- **Lineage**: `derivation(input_id, output_id, transform_version, run_id)`; claims/edges FK to spans or premise claims.
- **Determinism**: every read orders by stable keys; the packet must be byte-identical to M1's in-memory output.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| New dependency `pg` | Server mode needs a PostgreSQL wire client | Hand-writing the wire protocol is more code and risk than one widely used driver |
| Two ledger implementations | Local demo/tests must stay serverless (M1 promise); pilots need RLS | One mode only either breaks the offline demo or drops defense-in-depth isolation |
