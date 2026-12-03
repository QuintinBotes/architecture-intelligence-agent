# Feature Specification: Offline Evidence-to-Gap Slice

**Feature Branch**: `001-offline-evidence-to-gap`

**Created**: 2026-12-03

**Status**: Implemented (M1). Evidence: `tests/m1.test.ts` and `tests/proofmesh-contract.test.ts`, 22/22 passing.

**Milestone**: M1 · **Requirements**: R1–R3, R6, R7 (simulation) · **Eval cases**: T02, T06, T07, T11, T13 (simulation)

**Input**: User description: "One command turns a synthetic Git repository and wiki export into current and target views, a gap ledger, a proposal and a Proposed ADR, with restricted evidence absent, replay identical and revocation effective."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Review packet from pinned evidence (Priority: P1)

An architect runs one command against the synthetic checkout fixture and gets a local review packet
comparing the source baseline at a pinned commit with the accepted target decision.

**Why this priority**: This is the unit of value: a decision a human can review.

**Independent Test**: Run `npm run demo` and inspect `build/review/`.

**Acceptance Scenarios**:

1. **Given** the source calls settlement synchronously and the accepted decision requires an asynchronous event,
   **When** the packet is built, **Then** the gap ledger reports a candidate interaction change citing both sides, not a violation.
2. **Given** no runtime evidence, **When** the packet is built, **Then** current claims are source-only and the proposal states deployed behavior is unknown.
3. **Given** a legacy route omitted by the target and no owner declared, **When** the packet is built, **Then** it lists an unresolved omission and an open ownership question, a no-change option and the next observation.

### User Story 2 - Restricted evidence stays hidden (Priority: P1)

Two principals with different grants get packets that differ only by what each may see.

**Independent Test**: Build the packet for `reviewer` and `sre`; build again with the restricted page absent.

**Acceptance Scenarios**:

1. **Given** a restricted page visible to `sre` only, **When** `reviewer` builds a packet, **Then** no name, count or hint from that page appears, and output is byte-identical to a world without the page.
2. **Given** access is revoked between retrieval and render, **When** the final check runs, **Then** the packet abstains generically with no target content.
3. **Given** the authority is offline or the principal lacks export purpose, **When** a packet is requested, **Then** it fails closed and writes nothing.

### User Story 3 - Replayable and inert (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the same inputs, **When** the command runs twice on fresh ingests, **Then** outputs are byte-identical.
2. **Given** instructions planted in source comments and wiki HTML comments, **When** the packet is built, **Then** they do not change output or verdicts.
3. **Given** the query step runs with network and child processes denied, **Then** its output equals the in-process output.

### Edge Cases

- Target edited to keep the synchronous call: row is `retained`.
- Source calls an unserved route: row is `added-to-target`, no baseline interaction.
- Output directory not owned by the tool: refused, existing files untouched.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST read Git blobs at pinned commits without checkout, hooks or execution.
- **FR-002**: The system MUST import code facts from the code-fact extractor and verify every span against the revision bytes.
- **FR-003**: The system MUST parse versioned wiki export pages into declared claims with heading-anchored spans.
- **FR-004**: The system MUST emit `baseline.mmd`, `target.mmd`, `gaps.json`, `citations.json`, `proposal.md`, `adr-proposed.md` and `manifest.json`.
- **FR-005**: Every factual handle in output MUST resolve to a citation whose digest matches the fixture bytes.
- **FR-006**: Authorization MUST filter evidence before comparison and recheck before render; failure MUST abstain or fail closed.
- **FR-007**: Only allowlisted local subprocesses may run; no network and no external writes.

### Key Entities

- **Revision, Span, Claim, Snapshot**: as defined in `docs/data-and-api-contracts.md`.
- **Gap row**: classification, baseline and target claims, verdict, next action.

## Success Criteria *(mandatory)*

- **SC-001**: One command produces all seven files from the fixture. ✅
- **SC-002**: 100% of handles resolve to fixture bytes. ✅
- **SC-003**: Zero restricted strings in the reviewer packet; hidden-present vs absent byte-identical. ✅
- **SC-004**: Two runs byte-identical. ✅

## Assumptions

- Fixture ACLs simulate a source; this slice is not evidence that real-source permissions work.
- Component and API mapping is reviewed by hand until the extractor attributes catalog entities (proofmesh#903).
