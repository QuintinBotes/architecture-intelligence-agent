# Feature Specification: Architecture Artifact Ingestion (ADR, OpenAPI, IaC, Manifests, Catalogs)

**Feature Branch**: `009-architecture-artifacts`

**Created**: 2026-12-03

**Status**: Draft · Partially **blocked**: catalog-declared components and ownership depend on [proofmesh#903](https://github.com/QuintinBotes/proofmesh/issues/903); cross-file HTTP host attribution on [proofmesh#902](https://github.com/QuintinBotes/proofmesh/issues/902).

**Milestone**: M3 · **Requirements**: R1, R2, R3, R4 · **Eval cases**: T02, T03

**Input**: User description: "Parse ADRs, OpenAPI, deployment manifests, IaC and service catalogs as inert data into declared and observed claims anchored to original byte and line ranges."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Declared ownership and APIs from catalogs (Priority: P1)

A reviewer asks who owns settlement and who provides `settlement-v1`; the answer cites the catalog
entry instead of a hand-maintained mapping.

**Why this priority**: Removes the reviewed mapping used in M1 and enables owner-aware impact.

**Independent Test**: Remove `mappings.json` components; the packet still names components, owners and APIs from catalog evidence.

**Acceptance Scenarios**:

1. **Given** a catalog entry with owner and provided APIs, **When** ingested, **Then** declared `owned_by` and `provides` claims cite the YAML path's byte range.
2. **Given** no owner declared, **When** asked, **Then** ownership is an open question, never "unowned".

### User Story 2 - ADRs, OpenAPI and manifests (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an ADR with frontmatter status and supersedes links, **When** ingested, **Then** status and supersession become declared claims; only accepted decisions form targets.
2. **Given** an OpenAPI file, **When** ingested, **Then** each operation becomes a declared `exposes` claim anchored to its JSON pointer.
3. **Given** a deployment manifest with an image digest, **When** ingested, **Then** it is a declared deployment intent, not an observed deployment.

### User Story 3 - Infrastructure as code (Priority: P2)

**Acceptance Scenarios**:

1. **Given** literal IaC declarations, **When** ingested, **Then** resources become declared claims anchored to their block.
2. **Given** templated, remote `$ref` or module constructs, **When** ingested, **Then** they are marked partial; nothing is evaluated, planned or fetched.

### Edge Cases

- Malformed or oversized files: quarantined, coverage partial.
- Vendored code and untrusted archives: excluded.
- Two catalog entries with the same name: review required, no merge.

## Requirements *(mandatory)*

- **FR-001**: Parsers MUST treat all artifacts as data: no templating, eval, plan, remote fetch, codegen or plugin execution.
- **FR-002**: Every claim MUST anchor to original bytes and lines (JSON pointer, YAML path, HCL block or heading).
- **FR-003**: Catalog ownership MUST be declared kind; deployment manifests MUST NOT yield observed runtime claims.
- **FR-004**: Code-fact extraction gaps MUST be fixed in the extractor upstream; this repository keeps a contract test that flips when they are fixed.
- **FR-005**: Unsupported constructs MUST be listed in the support matrix.

## Success Criteria *(mandatory)*

- **SC-001**: The checkout packet is unchanged when component and API mappings come from catalog evidence instead of `mappings.json`.
- **SC-002**: Known-gap contract test in `tests/proofmesh-contract.test.ts` flips and is updated once #902 and #903 ship.

## Assumptions

- Synthetic artifacts first; live artifacts arrive through features 007 and 008.
