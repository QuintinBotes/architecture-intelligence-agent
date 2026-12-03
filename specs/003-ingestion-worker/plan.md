# Implementation Plan: Resumable Ingestion Worker

**Branch**: `003-ingestion-worker` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #3

## Summary

Introduce the connector port from `docs/ingestion-spec.md` and a worker that drives it through
backfill, incremental and reconcile jobs. Each page of work commits ledger rows, lineage, job state
and cursor in one ledger transaction. A **fault-injecting fixture connector** (wrapping today's Git
and wiki-export readers) proves crash safety, retries, quarantine and partial coverage without any
live source.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new; uses the `Ledger` port (feature 002).
**Storage**: `job`, `quarantine`, `coverage` tables added to the ledger schema.
**Testing**: `node:test`; kill-at-every-step harness spawns the worker as a child process and kills it at named checkpoints.
**Project Type**: CLI worker (`archintel worker run --scope …`).
**Constraints**: retries ≤5 with exponential backoff and jitter, honor Retry-After; bounded per-instance concurrency; 1 MiB text cap.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Connector port has no write operations; worker holds read-only credentials | Pass |
| II Evidence first | Partial coverage published, absence never inferred | Pass |
| III Authorize first | Worker never serves content; 403 hides and invalidates | Pass |
| IV No egress | Fixture connector is local; live connectors are 007/008 | Pass |
| V Deterministic | Stable tie-break by source ID; injected clock and jitter seed in tests | Pass |
| VI Test first | T01/T09 fixtures before worker code | Pass |
| VII Reuse upstream | Proofmesh still the code-fact extractor | Pass |
| VIII Simplicity | In-process job loop on the ledger; no queue service | Pass |

## Project Structure

```text
src/connectors/
├── port.ts          # capabilities, discover, read, authorize, changes, reconcile
├── fixture.ts       # local Git + wiki export as a connector, with fault injection (429, timeout, 403, malformed, truncated)
src/worker/
├── worker.ts        # job loop: lease job → page → stage → commit(rows, lineage, job, cursor)
├── retry.ts         # backoff with jitter, Retry-After, attempt cap
└── reconcile.ts     # complete-scan diff → hide pending confirmation; tombstone only from authoritative delete
src/cli.ts           # `worker run` command
tests/worker.crash.test.ts      # kill at every checkpoint, compare with uninterrupted run (T01)
tests/worker.faults.test.ts     # 429/timeout/malformed/oversize/truncated (T09)
tests/worker.changes.test.ts    # edit/rename/move/split/delete (T03)
```

**Structure Decision**: New `connectors/` and `worker/` modules; existing `sources/` readers become the fixture connector's internals.

## Design Notes

- **Atomic page commit**: one ledger transaction per page writes revisions, spans, claims, derivations, `job.cursor` and `job.watermark`. A kill before commit replays the page; idempotent puts make replay harmless.
- **Stale events**: head pointer advances only if the incoming revision's source order is newer.
- **Priority**: revocation and delete changes are leased before content upserts.
- **Coverage**: per source/scope `complete|partial|unknown` with reason class; truncated enumeration is partial.

## Complexity Tracking

None.
