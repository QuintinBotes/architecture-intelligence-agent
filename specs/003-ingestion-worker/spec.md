# Feature Specification: Resumable Ingestion Worker

**Feature Branch**: `003-ingestion-worker`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M2 · **Requirements**: R1, R9 · **Eval cases**: T01, T03, T09

**Input**: User description: "A worker that runs connectors through backfill and incremental sync with checkpoints, bounded retries, quarantine and reconciliation, committing rows, lineage and cursor atomically."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Crash-safe backfill (Priority: P1)

An operator starts a scoped backfill; the worker is killed partway; on restart it resumes from the
last durable checkpoint with no duplicate, skipped or rolled-back revision.

**Why this priority**: Without safe resumption every later connector risks silent gaps.

**Independent Test**: Kill the worker between staging and cursor commit at each step of a fixture sync; restart; compare the ledger with an uninterrupted run.

**Acceptance Scenarios**:

1. **Given** a batch processed twice, **When** the second run commits, **Then** there is one active head per item and no duplicates.
2. **Given** a kill before the cursor transaction, **When** the worker restarts, **Then** it replays from the previous watermark and the result equals an uninterrupted run.
3. **Given** a stale event for an older revision after a newer one, **When** it is processed, **Then** the newer head stays active.

### User Story 2 - Incremental sync and change handling (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an edit, **When** the change is synced, **Then** a new revision is stored and current derived claims are invalidated and recomputed.
2. **Given** a rename or move, **When** synced, **Then** wiki identity is kept, Git rename is a reviewed link, and a move across scopes gets a fresh permission decision.
3. **Given** an item missing from a complete scan, **When** reconciliation runs, **Then** it is hidden pending confirmation; a partial scan never marks deletion.

### User Story 3 - Bounded failure (Priority: P2)

**Acceptance Scenarios**:

1. **Given** rate limiting, **When** the source returns 429 with Retry-After, **Then** the worker backs off with jitter and retries at most five times within job limits.
2. **Given** an item that keeps failing, **When** retries are exhausted, **Then** only that item is quarantined and coverage is published as partial.
3. **Given** a 403, **When** it occurs, **Then** the worker never retries with broader credentials; the item is hidden and invalidated, not labeled deleted.
4. **Given** an expired cursor, **When** sync resumes, **Then** it restarts from the last durable watermark.

### Edge Cases

- Truncated or partial enumeration is recorded as partial, never as a complete tree.
- Oversized (>1 MiB) or malformed input is flagged and quarantined, not truncated silently.
- Cross-page race: overlap replay plus reconciliation.

## Requirements *(mandatory)*

- **FR-001**: The worker MUST drive the connector port (`capabilities`, `discover`, `read`, `changes`, `reconcile`) from `docs/ingestion-spec.md`.
- **FR-002**: Rows, lineage, job state and cursor MUST commit in one transaction.
- **FR-003**: Retries MUST be bounded (≤5), honor Retry-After and use exponential backoff with jitter.
- **FR-004**: Failed items MUST be quarantined individually with coverage published as partial.
- **FR-005**: Polling MUST use a timestamp overlap, stable tie-break and bounded per-instance concurrency.
- **FR-006**: Daily full scoped reconciliation MUST hide missing items pending confirmation; tombstones come only from authoritative deletes or verified manifests.
- **FR-007**: Revocations MUST be prioritized over content changes in the queue.
- **FR-008**: The worker MUST hold read-only upstream credentials that no model or query path can reach.

### Key Entities

- **Job**: scope, phase (backfill, incremental, reconcile), watermark, cursor, attempts, state.
- **Quarantine entry**: item ref, error class, attempts, first and last seen (no private text).
- **Coverage**: per source and scope: complete, partial, unknown, with reason class.

## Success Criteria *(mandatory)*

- **SC-001**: Kill-at-every-step fixture: ledger equals the uninterrupted run in 100% of trials (T01).
- **SC-002**: Simulated 429/timeout/malformed fixtures: deadlines hold, retries ≤5, coverage partial, no inferred absence (T09).
- **SC-003**: Rename/move/split fixtures: no false retirement (T03).

## Assumptions

- M2 exercises the worker with simulated connectors over the fixture; live connectors are features 007 and 008.
- Webhooks are a later latency optimization, never an authority.
