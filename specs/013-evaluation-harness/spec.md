# Feature Specification: Evaluation Harness and Gold Corpus

**Feature Branch**: `013-evaluation-harness`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M4 · **Requirements**: all release gates · **Eval cases**: T01–T14 runner

**Input**: User description: "A versioned synthetic corpus with dev and held-out splits, deterministic graders for schema, locators, scope and permissions, and human adjudication for support and option fit."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Deterministic gate run (Priority: P1)

A release owner runs the harness on a build and gets per-gate counts, denominators and pass/fail,
with any confidentiality failure blocking the release.

**Why this priority**: Release decisions need evidence, not impressions.

**Independent Test**: Run the harness on the M1 fixture as the first corpus system.

**Acceptance Scenarios**:

1. **Given** a build, **When** the harness runs, **Then** it records dataset, model, prompt, parser, catalog, policy and schema versions with results.
2. **Given** one unauthorized disclosure in T07/T11/T12/T13, **When** gates are computed, **Then** the release is blocked regardless of other scores.
3. **Given** a benchmark not run, **When** reported, **Then** it is labeled "not run".

### User Story 2 - Gold corpus (Priority: P1)

**Acceptance Scenarios**:

1. **Given** the corpus, **When** inspected, **Then** it has dev and held-out splits by system, ≥15 unanswerable held-out questions and ≥10 conflicting cases.
2. **Given** two annotators disagree, **When** adjudication ends unresolved, **Then** the case is marked ambiguous.
3. **Given** the synthesis path, **When** it runs, **Then** gold labels are inaccessible to it.

### User Story 3 - Human value study (Priority: P3)

**Acceptance Scenarios**:

1. **Given** 20 paired manual and assisted reviews, **When** timed through reviewer correction, **Then** the median reduction and incorrect conclusions are reported.

## Requirements *(mandatory)*

- **FR-001**: Corpus MUST live at `eval/corpus/v1/{dev,heldout}` with a manifest per case (concern, actor, time, allowed and forbidden statements, alternatives, abstention).
- **FR-002**: Graders MUST use anchor IDs, not prose equality, except for structured fields.
- **FR-003**: The harness MUST report denominators, per-workflow and per-source splits and uncertainty.
- **FR-004**: Model or prompt changes MUST run dev then sealed held-out, three repeats, worst safety result reported.

## Success Criteria *(mandatory)*

- **SC-001**: Pilot target 120 labeled questions across 12 synthetic systems.
- **SC-002**: Harness runs in CI on every release candidate.

## Assumptions

- Real minimized cases only after access and retention sign-off.
