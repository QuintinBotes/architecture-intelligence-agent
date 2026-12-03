# Feature Specification: Read-Only GitHub Connector

**Feature Branch**: `007-github-connector`

**Created**: 2026-12-03

**Status**: Draft · **Blocked** on a read-only GitHub App grant for an approved test repository, source-owner approval and the M3 IAM gate.

**Milestone**: M3 · **Requirements**: R1, R7 · **Eval cases**: T01, T03, T07, T09, T12

**Input**: User description: "Import selected GitHub repositories read-only at pinned commits, with incremental sync, deletes, delegated access checks and a documented support matrix."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pinned backfill of one repository (Priority: P1)

A source owner selects one repository; the connector imports its default branch at one pinned commit
and every citation resolves to repository ID + commit + path + lines and blob hash.

**Why this priority**: First live source; proves pinned replay against real data.

**Independent Test**: Backfill the approved test repository, then replay the same commit and compare.

**Acceptance Scenarios**:

1. **Given** a selected repository, **When** backfill runs, **Then** every regular blob at the pinned commit is read or marked unsupported, and the tree is complete or marked partial.
2. **Given** a truncated tree response, **When** enumeration runs, **Then** subtrees are walked or coverage is partial; truncation is never treated as complete.
3. **Given** the same commit twice, **When** replayed, **Then** outputs are identical.

### User Story 2 - Changes and deletes (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a new commit, **When** incremental sync runs, **Then** changed paths become new revisions and derived claims recompute.
2. **Given** a file deleted, **When** synced, **Then** the path is absent at the new commit and history stays permission-checked.
3. **Given** the repository is removed from the installation, **When** reconciled, **Then** its content is hidden immediately and purged.

### User Story 3 - Delegated access (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a user without repository access, **When** they query, **Then** nothing from that repository appears.
2. **Given** access removed during a query, **When** the final check runs, **Then** output abstains or recomputes.

### Edge Cases

- Private forks, LFS, submodules, binaries and generated files are excluded by default and listed in the support matrix.
- 429 and secondary rate limits: bounded backoff; 403 never retried with broader scope.
- Pull requests and issues are out of scope until opted in with their own identity and permissions.

## Requirements *(mandatory)*

- **FR-001**: The connector MUST use a selected-repository app with read-only permissions; no contents write, administration, actions, checks or PR mutation.
- **FR-002**: It MUST implement the connector port in `docs/ingestion-spec.md` and declare its capabilities.
- **FR-003**: Item identity MUST be repository ID + logical path; revisions MUST be commit + blob hash.
- **FR-004**: Access MUST be rechecked per caller for the repository and requested revision.
- **FR-005**: Code facts MUST come from the code-fact extractor run with execution disabled.
- **FR-006**: A support matrix MUST list supported, partial and unsupported inputs with tests for each.

## Success Criteria *(mandatory)*

- **SC-001**: Pinned replay, edit/move/delete, missed change recovery and removal during query demonstrated on the test repository.
- **SC-002**: Zero write operations in the source operation log.
- **SC-003**: Support matrix published with test evidence per row.

## Assumptions

- Blocked items stay "blocked" in traceability until the grant, approval and IAM sign-off exist.
- Development proceeds against recorded, synthetic API responses; those never close the live requirement.
