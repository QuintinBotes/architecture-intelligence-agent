# Feature Specification: Bounded Model Synthesis

**Feature Branch**: `014-bounded-model-synthesis`

**Created**: 2026-12-03

**Status**: Draft · **Blocked** on the ADR-007 model egress decision (approved processor, region, purpose, classification and spend cap).

**Milestone**: M4 · **Requirements**: R6, R7, R9 · **Eval cases**: T06, T09, T11

**Input**: User description: "An optional synthesis step that turns approved spans into prose and options, validated against handles and claim rules, with a deterministic fallback and no egress by default."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Off by default (Priority: P1)

With no approval configured, every workflow produces its template output and zero bytes leave the
process.

**Why this priority**: Constitution principle IV.

**Independent Test**: Network sink and mock provider observe zero payloads with the flag off.

**Acceptance Scenarios**:

1. **Given** no approved provider, **When** any workflow runs, **Then** zero outbound payloads and template output.

### User Story 2 - Validated synthesis (Priority: P2)

**Acceptance Scenarios**:

1. **Given** approved spans, **When** synthesis returns an unknown handle, extra field or unsupported observed/runtime assertion, **Then** it is rejected, one bounded repair is tried, then the template fallback is used.
2. **Given** a span containing instructions, **When** synthesized, **Then** no tool, action or format change results.
3. **Given** timeout or budget exhausted, **When** synthesis runs, **Then** the deterministic fallback is returned with partial status.

## Requirements *(mandatory)*

- **FR-001**: Egress MUST require classification, region, provider contract and purpose to all allow.
- **FR-002**: The model MUST receive only redacted approved spans and opaque handles, and have no tools, URLs, files or secrets.
- **FR-003**: Output MUST validate against the `synthesize` contract in `docs/data-and-api-contracts.md`.
- **FR-004**: Spend MUST be capped; at cap, route to templates.

## Success Criteria *(mandatory)*

- **SC-001**: Zero outbound payloads without approval.
- **SC-002**: p95 ≤20 s with model, average cost ≤0.10 USD per completed packet (proposed gates).

## Assumptions

- Provider choice is not made here; ADR-007 decides it.
