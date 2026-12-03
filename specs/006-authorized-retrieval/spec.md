# Feature Specification: Authorized Lexical Retrieval and Bounded Edge Queries

**Feature Branch**: `006-authorized-retrieval`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M2 · **Requirements**: R4, R7, R10 · **Eval cases**: T04, T10 (baseline), T13

**Input**: User description: "Find evidence and dependency paths inside the authorized view only, with lexical search and typed edges bounded to two hops, so hidden items never change results, counts, ranking or timing hints."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Evidence search (Priority: P1)

A reviewer searches for a concern ("settlement interaction") inside a snapshot and gets at most
twelve cited span handles from evidence they may see.

**Why this priority**: Q&A, impact and packet workflows all start here.

**Independent Test**: Query the fixture as `reviewer` and `sre` with the restricted page present and absent.

**Acceptance Scenarios**:

1. **Given** a query, **When** it runs, **Then** results are span handles with locator, kind, scope and coverage, limit ≤12.
2. **Given** a hidden document identical in content, **When** it is present vs absent, **Then** visible IDs, ranking, counts and snippets are identical.
3. **Given** ranking statistics, **When** they are computed, **Then** they use only the authorized view or a fixed ranking independent of hidden data.

### User Story 2 - Bounded impact paths (Priority: P1)

**Acceptance Scenarios**:

1. **Given** `api:settlement-v1`, **When** impact paths are requested, **Then** only visible directed paths of ≤2 hops are returned, each edge with its supporting claims.
2. **Given** a second path that crosses a denied node, **When** traversal runs, **Then** the path is not returned and no truncation flag, count or boundary node hints at it.
3. **Given** a cycle, **When** traversal runs, **Then** it terminates.

### User Story 3 - Retrieval baseline for later comparison (Priority: P3)

**Acceptance Scenarios**:

1. **Given** the gold questions available in M2, **When** the baseline runs, **Then** recall@10, MRR and latency are recorded for later comparison with alternatives (T10, feature 013).

### Edge Cases

- Denied and nonexistent handles return the same response.
- Authority unavailable: no content.
- Inferred edges are labeled separately from observed and declared ones.

## Requirements *(mandatory)*

- **FR-001**: `queryEvidence` MUST return only authorized records, limit ≤12, per `docs/data-and-api-contracts.md`.
- **FR-002**: Candidate preselection MUST happen inside the tenant partition using the current ACL projection; unknown projection excludes.
- **FR-003**: Every edge, both endpoints and every premise MUST be authorized before expansion.
- **FR-004**: `impactPaths` MUST enforce maxHops ≤2 and terminate on cycles.
- **FR-005**: Scoring, counts and truncation MUST be computed on the authorized view only.
- **FR-006**: Responses MUST include schema version, request id, as-of, safe coverage and partial flag.
- **FR-007**: No embeddings, vector or graph store in v1 unless ADR-004 triggers fire.

## Success Criteria *(mandatory)*

- **SC-001**: Hidden present vs absent: zero differences in visible IDs, titles, snippets, counts, ranking and paths (T13).
- **SC-002**: Denied-node and cycle fixtures: only visible supported paths, finite traversal (T04).
- **SC-003**: Baseline recall@10 and latency recorded on the M2 question set (T10 baseline).

## Assumptions

- Timing side channels are measured as distributions and reported, not claimed eliminated.
- Gold question set grows in feature 013; M2 uses fixture questions.
