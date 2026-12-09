---
description: "Task list for 015-interfaces"
---

# Tasks: Interfaces (CLI, Local HTTP, Read-Only MCP, Claude Code Plugin)

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #15 · **Depends on**: #5 (policy), #6 (retrieval)

**Tests**: Required; written first and failing.

## Phase 1: Foundational

- [x] T001 Test: the service exposes exactly the five operations, each answer carries `schemaVersion`, `requestId`, `asOf`, `coverage`, `partial` (FR-001, FR-003) (`tests/interfaces.test.ts`)
- [x] T002 Implement `src/service.ts`: field lists, input validation, token-first authentication, per-request audit; extend the audit operation union in `src/policy/audit.ts`

## Phase 2: User Story 1 - Same answer through every client (P1) 🎯 MVP

- [x] T003 [US1] Test: T14 parity, spawned `archintel query`/`review` vs `archintel serve` vs `archintel mcp`: identical outputs, files and audited policy decisions (`tests/interfaces.test.ts`)
- [x] T004 [US1] Test: principal only from the verified token; `principal`/`tenant` fields rejected; bad token identical 401 (FR-002)
- [x] T005 [US1] Test: T13 and T07 through HTTP and MCP (hidden present vs absent; hidden vs nonexistent citation handle; revoke before request and before render; source offline)
- [x] T006 [US1] Implement `src/interfaces/http.ts` (loopback bind, size and time limits, no CORS, JSON only)
- [x] T007 [US1] Implement `src/interfaces/mcp.ts` (JSON-RPC 2.0: `initialize`, `ping`, `tools/list`, `tools/call`)
- [x] T008 [US1] Add `archintel serve` and `archintel mcp` to `src/cli.ts`

## Phase 3: User Story 2 - Operator functions separate (P2)

- [x] T009 [US2] Test: `migrate`, `ingest-fixture`, sync and SQL-like names are unreachable through HTTP and MCP (same response as any unknown operation)

## Phase 4: Plugin (FR-004)

- [x] T010 Test + implement `integrations/claude-code/` (manifest, `.mcp.json` → `archintel mcp`, README; no hooks or commands; one opt-in Stop hook since ADR-015, #203)

## Phase 5: Polish

- [x] T011 [P] README section on interfaces; `docs/traceability.md` R11 row

## Dependencies

T001–T002 block all stories. T006/T007 independent of each other. T008 needs both.
