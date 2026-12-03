# Implementation Plan: Revocation, Deletion, Lineage Purge and Backup Fencing

**Branch**: `004-revocation-and-purge` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #4

## Summary

Make revocation and deletion first-class ledger events. Revocation bumps the policy epoch and
invalidates jobs and managed outputs; the broker (005) denies on the next decision. Deletion writes
a text-free tombstone, hides the item synchronously, then a purge job walks `derivation` lineage to
clear every derived row and verifies with an inventory scan. Restores open in a **fenced** state
and serve nothing until tombstones and revocations recorded after the backup replay and T07/T12/T13
pass.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new; `Ledger` (002), broker (005), worker (003).
**Storage**: `tombstone`, `purge_job`, `restore_fence` tables; tombstone log also exported to a separate append-only file so it survives a DB restore.
**Testing**: `node:test`; drill test backs up the ledger, deletes, restores the older copy and asserts fencing.
**Constraints**: hide synchronously; purge target ≤24 h; tombstones hold no private text.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Purge acts on our stores only | Pass |
| II Evidence first | Narrower claims rebuilt only from still-authorized premises | Pass |
| III Authorize first | Hidden before purge; restored copy fenced | Pass |
| IV No egress | n/a | Pass |
| V Deterministic | Purge is idempotent and replayable from tombstones | Pass |
| VI Test first | T07/T12/T13 drills written first | Pass |
| VII Reuse upstream | Utopia's append-only audit idea for the tombstone log | Pass |
| VIII Simplicity | Lineage table walk; no separate purge service | Pass |

## Project Structure

```text
src/purge/
├── tombstone.ts     # record (tenant, item handle, reason class, time, epoch) to ledger + append-only log
├── lineage.ts       # walk derivation graph from an item to every derived row
├── purge.ts         # hide now; purge job clears bodies, spans, claims, edges, snapshots, caches, export staging; inventory verify
└── restore.ts       # fence → replay tombstone log + revocations → revalidate grants → run gates → open
src/authz.ts         # epoch check; hidden items excluded from authorizedView
tests/purge.revoke.test.ts      # revoke before/during request; other principals unaffected (T07)
tests/purge.delete.test.ts      # delete → unservable now, purged after job, inventory clean (T12)
tests/purge.restore.test.ts     # restore older backup → fenced until replay (T12)
tests/purge.noninterference.test.ts  # hidden present vs absent after purge (T13)
```

**Structure Decision**: New `purge/` module; uses ledger lineage rather than per-store bookkeeping.

## Design Notes

- **Two clocks** (Utopia idea): tombstones carry the source event time and the capture time, so replay after restore is ordered.
- **403 / ambiguous 404** hide and invalidate but never write a deletion tombstone.
- **Residual risk**: text already displayed or downloaded cannot be recalled; documented in the runbook.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Tombstone log outside the DB | A restore must not erase the record of deletes made after the backup | Keeping tombstones only in the DB loses them on restore |
