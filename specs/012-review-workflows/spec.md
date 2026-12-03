# Feature Specification: Review Workflows (Q&A, Drift, Impact, Options, Diagrams, ADR Drafts, Proposals)

**Feature Branch**: `012-review-workflows`

**Created**: 2026-12-03

**Status**: Draft · M1 covers one drift comparison, ≤2-hop impact, options from visible gaps and local drafts.

**Milestone**: M4 · **Requirements**: R2–R6 · **Eval cases**: T02–T06

**Input**: User description: "Answer architecture questions, detect drift between baseline and target, trace blast radius, compare options under constraints, and draft C4 views, proposals and Proposed ADRs, all from authorized evidence."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Evidence-cited Q&A (Priority: P1)

A service owner asks "what runs checkout today?" and gets a cited answer that separates source
evidence, declared intent and unknown deployed behavior.

**Why this priority**: The most frequent question; it sets trust.

**Independent Test**: Gold questions from feature 013 for inventory and current-state intents.

**Acceptance Scenarios**:

1. **Given** static evidence only, **When** asked what runs in production, **Then** the answer cites spans and says deployed behavior is unknown.
2. **Given** an unanswerable question, **When** asked, **Then** the agent abstains and says what evidence would answer it.

### User Story 2 - Drift, impact and options (Priority: P1)

**Acceptance Scenarios**:

1. **Given** two pinned snapshots with aliases, **When** compared, **Then** ambiguous entity matches require review and both sides are kept.
2. **Given** a proposed removal, **When** impact runs, **Then** visible directed paths and known owners are listed within the hop limit; inferred clients are separate.
3. **Given** constraints (loss tolerance, latency budget, team capacity), **When** options are compared, **Then** no-change and at least one credible alternative are shown with trade-offs, assumptions and a discriminating experiment; missing constraints are requested.
4. **Given** two teams with different constraints, **When** options run, **Then** recommendations differ conditionally and no cost numbers are invented.

### User Story 3 - Historical questions and migration proposals (Priority: P2)

**Acceptance Scenarios**:

1. **Given** an as-of date, **When** asked how the system looked then, **Then** only revisions effective at that date and still authorized are used.
2. **Given** a target state, **When** a migration proposal is drafted, **Then** it sequences evidence collection, contract agreement, controlled migration and retirement decision, all marked Proposed.

### User Story 4 - Views (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a scope, **When** context and container views are drafted, **Then** every node and edge resolves to evidence and diagram labels contain no active directives.

### Edge Cases

- Future-dated target: deadline "not yet due".
- Conflicting "approved" labels: both kept, no silent truth selection.

## Requirements *(mandatory)*

- **FR-001**: Each workflow MUST run on the authorized view and recheck before output.
- **FR-002**: Every factual proposition MUST resolve to evidence or premise claims.
- **FR-003**: Options MUST include no-change and state assumptions, trade-offs and verification; no invented costs or dates.
- **FR-004**: All outputs MUST be local files; ADRs MUST be `status: proposed`.
- **FR-005**: Every workflow MUST work without a model (templates).

## Success Criteria *(mandatory)*

- **SC-001**: Claim and gap correctness ≥95% on the gold set; abstention ≥90% on unanswerable (gates in `docs/evaluation.md`).
- **SC-002**: Zero invented citations on critical cases.

## Assumptions

- Model synthesis is optional (feature 014); all workflows ship template-first.
