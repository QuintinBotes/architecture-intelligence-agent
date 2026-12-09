# Implementation Plan: Interfaces (CLI, Local HTTP, Read-Only MCP, Claude Code Plugin)

**Branch**: `015-interfaces` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #15

## Summary

One typed service module, `src/service.ts`, holds the five gated operations of
`docs/data-and-api-contracts.md` (`queryEvidence`, `compareSnapshots`, `impactPaths`, `draftPacket`,
`resolveCitation`). Every operation takes the **bearer token**, not a principal: the service
authenticates it against the configured issuers first (`authenticate`, feature 005), so no caller
can hand it an unverified principal, and the tenant comes from the issuer. It then validates the
input against a closed field list (unknown fields, including any `principal` or `tenant`, are a
`BAD_REQUEST`), loads the tenant's ledger, builds the authorized view through the policy broker and
calls the existing functions (`queryEvidence`, `impactPaths`, `compare`, `reviewPacket`). Each
request appends a private-text-free audit trail, as `review` does.

Two thin adapters call only that service:

- **Local HTTP** (`src/interfaces/http.ts`, `node:http`): `POST /v1/<operation>`, JSON in/out,
  `Authorization: Bearer`, bound to `127.0.0.1`; body ≤64 KiB, ≤10 s per request; no CORS headers,
  JSON content type required (a browser cannot send it cross-origin without a preflight that fails).
- **Read-only MCP over stdio** (`src/interfaces/mcp.ts`): newline-delimited JSON-RPC 2.0 subset
  (`initialize`, `ping`, `tools/list`, `tools/call`); one tool per operation with a JSON Schema
  generated from the same field list; the token is read once at start (file or `ARCHINTEL_TOKEN`)
  and re-verified on every call, so expiry ends access.

The Claude Code plugin (`integrations/claude-code/`) is a manifest and an `.mcp.json` that start
`archintel mcp`; no commands or write tools, and since ADR-015 one opt-in, read-only Stop hook. The CLI keeps its commands; `serve` and `mcp`
are added. The parity test (T14) runs the same authorized request through CLI, HTTP and MCP.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new (`node:http`, `node:readline`).
**Storage**: none new; audit events append to the existing `audit_event` table.
**Testing**: `node:test`; HTTP on an ephemeral port on 127.0.0.1; MCP in-process over streams and
as a spawned `archintel mcp`; parity against spawned `archintel query` / `review`.
**Constraints**: body ≤64 KiB, request ≤10 s with a retry hint, strings ≤1024 chars, arrays ≤16.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | No operation writes upstream; MCP tools annotated read-only; operator commands (`migrate`, `ingest-fixture`, worker) have no route or tool | Pass |
| II Evidence first | Outputs are the existing span handles, gap rows and packet files | Pass |
| III Authorize first | Token verified before input is parsed or the ledger opened; principal never from input; same broker, view and pre-render recheck as the CLI | Pass |
| IV No egress | Local only: HTTP binds 127.0.0.1, MCP is stdio | Pass |
| V Deterministic | Responses are `stableStringify`d; request IDs derived as in feature 006 | Pass |
| VI Test first | T14 parity, T07/T13 per client, written first | Pass |
| VII Reuse upstream | Reuses policy, retrieval and packet modules; no MCP SDK dependency for a four-method subset | Pass |
| VIII Simplicity | One service, two adapters of ~100 lines; web UI and latency gate deferred | Pass |

## Project Structure

```text
src/service.ts               # OPERATIONS field lists, inputSchema, createService(deps) → five operations, openService(files)
src/interfaces/http.ts       # httpServer(service, limits), runHttp(service, port)
src/interfaces/mcp.ts        # mcpServer(service, token, in, out), runMcp(...)
src/policy/audit.ts          # audit operation union gains the five operation names
src/cli.ts                   # `serve` and `mcp` blocks + usage lines
integrations/claude-code/    # .claude-plugin/plugin.json, .mcp.json, README.md
tests/interfaces.test.ts     # T14 parity, FR-001..004, T07/T13 per client, limits, operator isolation, plugin shape
```

## Design Notes

- **Errors**: one public shape `{error:{code,message}}`; HTTP status by code (400, 401, 403
  `POLICY_BLOCK`, 404 `NOT_FOUND`, 413, 415, 503 `UNAVAILABLE`/`TIMEOUT` with `Retry-After`, 500
  `INTERNAL` with a generic message). Unknown routes and operator names give the same 404 as any
  unknown operation. Denied and nonexistent citation handles give one `NOT_FOUND`; only the audit
  (`decide deny` vs `lookup absent`) tells them apart.
- **`resolveCitation`**: `{opaqueHandle, purpose}`; rechecks `retrieve` and the purpose live for the
  span's own revision (historical revisions are checked as historical).
- **`compareSnapshots`**: `{baselineId, targetId}` over the `retrieve` view; a hidden or unknown
  snapshot is `NOT_FOUND`. `SCOPE_MISMATCH` / `AMBIGUOUS_MAPPING` are not implemented (deferred).
- **`draftPacket`**: `{constraints?}` → `reviewPacket` (same recheck-before-render loop); returns
  the rendered files, so the bytes equal `archintel review`'s.
- **Request ID** stays derived from the request (feature 006), so equal requests answer with equal
  bytes; the audit carries a random per-request ID.

## Complexity Tracking

None.

## Deferred

SC-002 latency gate (p95 ≤3 s under ten clients) not measured; web UI; `draftPacket`
`workflow/format/exportIntent` fields (feature 012); `compareSnapshots` scope-mismatch codes; HTTP
over anything but loopback (needs TLS and deployment, feature 016).
