# Feature Specification: Extensible Pattern Catalog with Describe/Detect/Recommend Gates

**Feature Branch**: `011-pattern-catalog-gates`

**Created**: 2026-12-03

**Status**: Draft · Describe-only import of 266 Unknot cards exists (M1); detect and recommend are disabled.

**Milestone**: M4 · **Requirements**: R5, R8 · **Eval cases**: T05, T08

**Input**: User description: "A catalog of architecture patterns where describing, detecting and recommending are separate capabilities, each enabled per pattern only after fixture evidence, with custom packs added without changing the core."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - No forced match (Priority: P1)

A reviewer looks at a system with CQRS-like file names but plain CRUD behavior; the agent does not
label it CQRS and keeps the structural facts.

**Why this priority**: A wrong label misleads more than no label.

**Independent Test**: Run the T08 fixtures (CQRS-like names, CRUD negative, hybrid, unknown).

**Acceptance Scenarios**:

1. **Given** misleading names, **When** detection runs, **Then** no match is reported and facts stay intact.
2. **Given** a hybrid system, **When** detection runs, **Then** coexisting hypotheses are shown, each with evidence and counterevidence.
3. **Given** an unknown style, **When** asked, **Then** the agent abstains from a label.

### User Story 2 - Capability gates (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a pattern with describe enabled only, **When** detection is requested, **Then** it is reported as not supported, not as absent.
2. **Given** a pattern to promote to detect, **When** fewer than 20 held-out predictions exist or precision is below 90%, **Then** promotion is refused.
3. **Given** a release, **When** it ships, **Then** a report lists actual describe/detect/recommend coverage per pattern.

### User Story 3 - Custom packs (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a team adds a custom pattern pack, **When** it loads, **Then** its descriptions appear without changing core code, namespaced and starting describe-only.
2. **Given** a pack card that fails schema validation, **When** loaded, **Then** it is rejected with a reason.

### Edge Cases

- Recommendations always include the no-change option and hard disqualifiers.
- Vendored cards are read-only; local edits go in a separate pack.

## Requirements *(mandatory)*

- **FR-001**: Each pattern MUST carry independent describe, detect and recommend gates (disabled, experimental, enabled).
- **FR-002**: Promotion MUST require capability-specific fixtures: positive, misleading negative, insufficient, hybrid and unseen-naming cases.
- **FR-003**: Detect promotion MUST require ≥90% precision on ≥20 held-out predictions.
- **FR-004**: Recommendations MUST cite pattern cards and visible evidence, include the simplest alternative and state disqualifiers.
- **FR-005**: Custom packs MUST load by namespace with schema validation and no core changes.

## Success Criteria *(mandatory)*

- **SC-001**: T08 fixtures: zero forced matches.
- **SC-002**: Release report of D/E/R coverage generated from gate state, not plans.

## Assumptions

- Starter set is five patterns chosen with the architecture lead (implementation plan M4).
