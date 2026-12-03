# Feature Specification: Deployment and Operations

**Feature Branch**: `016-deployment-and-operations`

**Created**: 2026-12-03

**Status**: Draft · CI workflow exists (typecheck, tests, demo).

**Milestone**: M5 · **Requirements**: R9 · **Eval cases**: T09, T12

**Input**: User description: "A per-tenant, customer-controlled deployment with CI/CD, observability, backup and restore, runbooks and load, latency and cost evidence."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Safe release pipeline (Priority: P1)

Every pull request runs types, tests, denial and noninterference tests, replay, secret scan,
dependency/licence/SBOM checks and the deterministic packet diff before merge.

**Independent Test**: Open a PR that breaks determinism or adds a fake secret; CI blocks it.

**Acceptance Scenarios**:

1. **Given** a PR, **When** CI runs, **Then** all PR gates in `docs/operations.md` run and block merge on failure.
2. **Given** a release candidate, **When** promoted, **Then** the sealed eval suite, restore drill and security sign-off are recorded.

### User Story 2 - Hardened runtime (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the container, **When** it runs, **Then** it is non-root with a read-only filesystem, deny-by-default egress and networkless parsing.
2. **Given** query and worker roles, **When** inspected, **Then** neither holds migration or table-owner credentials.

### User Story 3 - Observability, restore and capacity (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the dashboard, **When** viewed, **Then** it shows freshness, errors, revocation queue, latency, cost and eval status without private text or item IDs as labels.
2. **Given** a quarterly restore drill, **When** run into isolation, **Then** revocations replay, T07/T12/T13 pass and RPO ≤24 h / RTO ≤4 h are measured.
3. **Given** the test envelope (50,000 revisions, ten concurrent queries), **When** load-tested, **Then** latency, cost and storage amplification are reported.

## Requirements *(mandatory)*

- **FR-001**: One versioned package for query and worker with pinned lockfiles.
- **FR-002**: Runbooks MUST cover source outage, stalled backfill, deletion/access incident, provider degradation and backup/restore.
- **FR-003**: Migrations MUST be additive with dual-read and a rollback plan; tombstones and epochs never roll back.
- **FR-004**: Infrastructure provisioning is human-operated, never an agent capability.

## Success Criteria *(mandatory)*

- **SC-001**: Restore drill passes before the first live pilot.
- **SC-002**: Load, latency and cost report published with measured numbers.

## Assumptions

- Requires a named service owner and escalation rota; none exists yet (blocker for live release).
