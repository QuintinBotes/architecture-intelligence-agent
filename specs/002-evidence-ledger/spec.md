# Feature Specification: Versioned, Tenant-Isolated Evidence Ledger

**Feature Branch**: `002-evidence-ledger`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M2 · **Requirements**: R1, R3, R7, R9 · **Eval cases**: T01, T03, T07, T12, T13

**Input**: User description: "Replace the in-memory corpus with a durable, versioned, permission-aware store of sources, revisions, spans, claims, entities and snapshots, isolated per tenant."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Durable, immutable evidence (Priority: P1)

An operator ingests the fixture once, restarts the service, and every review packet is the same as
before restart, citing the same immutable revisions and spans.

**Why this priority**: Every later workflow and connector writes to and reads from this store.

**Independent Test**: Ingest, restart, build packet; compare with the M1 in-memory packet byte for byte.

**Acceptance Scenarios**:

1. **Given** an ingested revision, **When** the same revision is written again, **Then** exactly one row exists and nothing changes.
2. **Given** a stored revision, **When** anyone tries to change its bytes or metadata, **Then** the write is rejected; only an explicit purge marker may replace content.
3. **Given** the ledger after restart, **When** a packet is built, **Then** it is byte-identical to the in-memory packet for the same inputs.

### User Story 2 - Tenant isolation (Priority: P1)

Two tenants use identical native IDs; neither can see, count or infer the other's data.

**Independent Test**: Load the fixture into tenants t1 and t2 with colliding IDs; query as each.

**Acceptance Scenarios**:

1. **Given** two tenants with the same native IDs, **When** a t1 principal queries, **Then** results contain only t1 rows and match a world where t2 does not exist.
2. **Given** a query role, **When** it tries to bypass isolation (no tenant context, direct table access), **Then** the store returns nothing or refuses.

### User Story 3 - Snapshots and claims with lineage (Priority: P2)

A reviewer pins a baseline and target snapshot; every claim, edge and gap row traces back through
derivations to spans.

**Acceptance Scenarios**:

1. **Given** a snapshot, **When** later revisions arrive, **Then** the snapshot manifest still lists the original revisions.
2. **Given** any claim, **When** lineage is queried, **Then** it returns its spans, premises and the transform version that produced it.
3. **Given** a security deletion that removes a snapshot revision, **When** the snapshot is read, **Then** it is marked redacted-since-capture without revealing what was removed to unauthorized readers.

### Edge Cases

- Same bytes in two sources or tenants: identities and permissions are never fused.
- Parser version changes: a new derivation, old claims kept until superseded.
- Store unavailable mid-request: request fails safely, no partial packet.

## Requirements *(mandatory)*

- **FR-001**: The ledger MUST persist Principal, SourceItem, Revision, EvidenceSpan, Entity, Edge, Claim, Snapshot, Gap, Derivation and Packet records per `docs/data-and-api-contracts.md`.
- **FR-002**: Revisions and spans MUST be immutable except for explicit purge markers.
- **FR-003**: Writes MUST be idempotent on `(tenant, instance, item, revision, parserVersion, policyVersion)`.
- **FR-004**: Every row MUST be tenant-scoped; isolation MUST hold even if application filtering is bypassed (defense in depth).
- **FR-005**: Query roles MUST NOT own tables or bypass row isolation.
- **FR-006**: Every claim, edge and gap MUST record lineage to spans and transform versions; no ungrounded edge or dangling endpoint may be stored.
- **FR-007**: The ledger MUST support a lightweight local mode for tests and the demo and a server mode for pilots, with identical behavior.
- **FR-008**: Schema changes MUST be additive and tested against previous golden fixtures before writers switch.

### Key Entities

As in `docs/data-and-api-contracts.md`, plus Derivation `(inputIds, outputId, transformVersion, runId)`.

## Success Criteria *(mandatory)*

- **SC-001**: All M1 tests pass with the ledger replacing the in-memory corpus.
- **SC-002**: Duplicate ingest of the same batch changes zero rows (T01).
- **SC-003**: Cross-tenant fixture: zero rows, counts or timings attributable to the other tenant in tested queries (T07, T13).
- **SC-004**: A direct-access bypass review finds no path for the query role around isolation.

## Assumptions

- Server mode targets PostgreSQL with row-level security (ADR-003, ADR-010); local mode uses the runtime's embedded SQL store.
- No live sources are loaded until the IAM gate is signed.
