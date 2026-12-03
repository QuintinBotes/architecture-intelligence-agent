# Feature Specification: Interfaces (CLI, Local HTTP, Read-Only MCP, Claude Code Plugin)

**Feature Branch**: `015-interfaces`

**Created**: 2026-12-03

**Status**: Draft · CLI exists (M1).

**Milestone**: M5 · **Requirements**: R11 · **Eval cases**: T14, T07, T13

**Input**: User description: "Expose the typed service through CLI, a local authenticated HTTP API, a read-only MCP server and a thin Claude Code plugin, all calling the same gated operations."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Same answer through every client (Priority: P1)

A reviewer runs the same authorized query through the CLI and through the Claude Code plugin and gets
the same policy decisions, citations and draft class.

**Why this priority**: A second client must not become a second, weaker path.

**Independent Test**: T14 parity test over the fixture.

**Acceptance Scenarios**:

1. **Given** one query, **When** run through CLI, HTTP, MCP and plugin, **Then** decisions, citation resolution and outputs match.
2. **Given** a client, **When** it requests raw SQL, index access or source credentials, **Then** no such operation exists.
3. **Given** T07 and T13, **When** run through each client, **Then** they pass.

### User Story 2 - Operator functions separate (Priority: P2)

**Acceptance Scenarios**:

1. **Given** sync and administration, **When** a query client or model asks for them, **Then** they are unavailable.

## Requirements *(mandatory)*

- **FR-001**: HTTP and MCP MUST map one-to-one to `queryEvidence`, `compareSnapshots`, `impactPaths`, `draftPacket` and `resolveCitation`.
- **FR-002**: Principal MUST be injected from verified auth; never from request fields.
- **FR-003**: Responses MUST carry schema version, request id, as-of, coverage and partial.
- **FR-004**: The plugin MUST be read-only with no ambient privileges.

## Success Criteria *(mandatory)*

- **SC-001**: T14 parity: zero differences across clients.
- **SC-002**: p95 ≤3 s template path under ten concurrent clients (proposed gate).

## Assumptions

- Web UI is deferred (implementation plan).
