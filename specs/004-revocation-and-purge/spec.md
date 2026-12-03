# Feature Specification: Revocation, Deletion, Lineage Purge and Backup Fencing

**Feature Branch**: `004-revocation-and-purge`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M2 · **Requirements**: R7, R9 · **Eval cases**: T07, T12, T13

**Input**: User description: "When access is revoked or a source is deleted, stop serving immediately, purge every derived copy through lineage, and keep restored backups fenced until tombstones replay."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Immediate denial on revoke (Priority: P1)

A principal loses a group grant; their next request shows nothing derived from the revoked source,
while other principals who still have access are unaffected.

**Why this priority**: Unauthorized disclosure blocks release.

**Independent Test**: Revoke a group in the fixture authority between two requests, and between retrieval and render.

**Acceptance Scenarios**:

1. **Given** a revoked grant, **When** the principal requests a packet, **Then** no content, count or hint from the revoked scope appears.
2. **Given** another principal still authorized, **When** they request the same packet, **Then** their output is unchanged.
3. **Given** revocation during a request, **When** the final check runs, **Then** output is recomputed from still-authorized inputs or abstains.

### User Story 2 - Source deletion purges derived state (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a source item is deleted upstream, **When** the delete is synced, **Then** it is unservable at once and purged from raw bodies, spans, search rows, edges, claims, snapshots, caches, queues and managed exports within the purge window.
2. **Given** the purge job finishes, **When** an operator inspects every store with a test identity, **Then** no derived trace of the item remains except a tombstone without private text.

### User Story 3 - Restore is fenced (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a backup taken before a delete, **When** it is restored, **Then** the restored copy serves nothing until all later tombstones and revocations replay and grants are revalidated.
2. **Given** replay completes, **When** T07/T12/T13 run against the restored copy, **Then** they pass before it reopens.

### Edge Cases

- 403 or ambiguous 404: hide and invalidate, but do not record a deletion.
- Shared evidence used by several claims: narrower claims rebuilt only from still-authorized premises.
- Already-displayed or downloaded text cannot be recalled; this residual risk is documented, not hidden.

## Requirements *(mandatory)*

- **FR-001**: Revocation MUST deny on the next authoritative decision and increment the policy epoch.
- **FR-002**: Revocation MUST invalidate in-flight jobs and affected managed outputs.
- **FR-003**: Deletion MUST traverse lineage to every derived store listed in `docs/security-and-privacy.md`.
- **FR-004**: Items MUST be hidden synchronously and purged asynchronously within a target of ≤24 h, verified by an inventory job.
- **FR-005**: Tombstones MUST hold no private text and be kept at least as long as backups.
- **FR-006**: Restores MUST start fenced and reopen only after tombstone replay, grant revalidation and negative tests.
- **FR-007**: Security fixes, tombstones and policy epochs MUST NOT roll back with application code.

### Key Entities

- **Tombstone**: tenant, item handle, reason class, time, epoch.
- **Purge job**: tombstone ref, stores visited, counts removed, verification result.
- **Restore fence**: backup id, state (fenced, replaying, verified, open).

## Success Criteria *(mandatory)*

- **SC-001**: Zero unauthorized disclosures across revoke-before, revoke-during and second-tenant fixtures (T07).
- **SC-002**: Delete then restore-older-backup drill: item unservable immediately and in the restored copy until replay (T12).
- **SC-003**: Hidden-present vs absent comparison after purge is byte-identical (T13).

## Assumptions

- M2 proves this with the fixture authority and ledger; live delegated revocation is proven in M3.
- Retention windows are proposals pending data-owner approval.
