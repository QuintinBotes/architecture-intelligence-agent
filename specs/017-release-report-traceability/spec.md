# Feature Specification: Release Report and Traceability Closure

**Feature Branch**: `017-release-report-traceability`

**Created**: 2026-12-03

**Status**: Draft · `docs/traceability.md` has a delivery status table (M1).

**Milestone**: M5 · **Requirements**: R1–R11, investment, privacy

**Input**: User description: "Generate the traceability matrix and release report from test results so every requirement shows passed, partial, blocked, failed or not started with exact evidence."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Generated, not hand-edited, status (Priority: P1)

A sponsor opens the release report and sees each requirement's status backed by the exact build,
fixture, policy and versions that produced the evidence.

**Independent Test**: Run the generator on CI output; a failing test flips its requirement row.

**Acceptance Scenarios**:

1. **Given** test results tagged with R/T IDs, **When** the report generates, **Then** each requirement shows its status and evidence links.
2. **Given** a requirement whose real-source behavior was only mocked, **When** reported, **Then** it is not marked passed.
3. **Given** a blocked requirement, **When** reported, **Then** the blocker and its owner are shown.

### User Story 2 - Adoption decision inputs (Priority: P2)

**Acceptance Scenarios**:

1. **Given** M5 results, **When** the report generates, **Then** it includes paired-review results, latency/cost, data-handling and the proceed / buy / stop recommendation inputs.

## Requirements *(mandatory)*

- **FR-001**: Tests MUST be tagged with requirement and eval case IDs.
- **FR-002**: The report MUST be generated from CI artifacts and versioned with the build.
- **FR-003**: Permission failures MUST never be waived by other scores.

## Success Criteria *(mandatory)*

- **SC-001**: Every row of `docs/traceability.md` derives from generated evidence.

## Assumptions

- Sign-offs (policy, requirements matrix) are human actions recorded, not generated.
