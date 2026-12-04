# Implementation Plan: Read-Only Confluence Cloud Connector

**Branch**: `feat/008-confluence-connector` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #8

**Status**: Built and tested against synthetic responses in Confluence Cloud REST v2 shape, served by
a local test server. Live verification is **blocked** on a read-only `read:page:confluence` grant
for an approved test space, source-owner approval and the M3 IAM gate.

## Summary

A `ConfluenceConnector` implements connector port v1 (`src/connectors/port.ts`) over the
Confluence Cloud REST v2 page, page-version and space-page endpoints, read-only and GET-only. The
worker (feature 003) drives it unchanged. Page bodies in storage format (XHTML) are converted
deterministically to canonical Markdown-like text (`cfs1`) and then read by the existing md1
extractor, so citations get heading + occurrence + line selectors and digests exactly as wiki
export pages do. A `ConfluenceAuthority` implements `SourceAuthority` through delegated reads as
the end user.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping).
**Primary Dependencies**: none new; `node:http`/`node:https` for a tiny GET-only client.
**Storage**: existing ledger through the worker; no schema change.
**Testing**: `node:test`; a recorded-response server (`node:http` on 127.0.0.1, ephemeral port)
serves v2-shaped JSON built from `fixtures/confluence/` and records every request; the client's
DNS lookup is injected so `acme.x.test` resolves to the local server.
**Project Type**: library module used by the worker; no CLI command (no live credentials exist).
**Constraints**: host allowlist, no redirects, per-call timeout, response size cap, ≤5 retries
(worker), 429 Retry-After honored, 403 never retried, text ≤1 MiB.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | The only HTTP verb in the client is GET; tests assert every logged request is GET; comments and attachments are never requested | Pass |
| II Evidence first | Revisions are page versions with digests; macros and embeds are labeled unresolved, never guessed; partial scans infer nothing | Pass |
| III Authorize first | Query-time decisions come from delegated reads as the user; failure is `unknown` (fail closed); a move re-decides | Pass |
| IV No egress | No model; the only network peer is the configured site (tests: local server) | Pass |
| V Deterministic | Conversion is a pure function; pinned replay gives an identical ledger | Pass |
| VI Test first | Tests name T01/T03/T07/T09/T12; real Confluence behavior is **not** claimed: live rows stay blocked | Pass (live blocked) |
| VII Reuse upstream | Reuses the worker, md1 extractor, `addWikiVersion` and the policy broker | Pass |
| VIII Simplicity | One connector file, one converter, one tiny HTTP helper; bounded pages and version walks | Pass |

## Project Structure

```text
src/connectors/
├── http.ts              # GET-only client: host allowlist, no redirects, timeout, size cap
├── confluence.ts        # ConfluenceConnector (port v1), ConfluenceAuthority (SourceAuthority), token providers
src/extract/
└── storage.ts           # cfs1: Confluence storage XHTML → canonical Markdown-like text
fixtures/confluence/
├── site.json            # synthetic site acme.x.test: spaces, pages, versions, groups, restrictions, tokens
└── bodies/*.xml         # storage-format bodies
tests/
├── confluence-server.ts # recorded-response server (v2 shape), request log, fault plan
├── confluence.test.ts   # connector + worker + authority scenarios
└── confluence.storage.test.ts # one test per support-matrix row
docs/support-matrix-confluence.md
```

**Structure Decision**: The connector sits beside `fixture.ts`; the converter sits beside md1 in
`src/extract/`. Worker scope equals the connector instance (`confluence:<site>`), which spans all
allowlisted spaces, so a move between allowlisted spaces is seen as a parent change and hidden by
the worker for a fresh decision (item parents are immutable on main).

## Design Notes

- **Identity**: instance `confluence:<site>`, native ID = page ID, revision = version number,
  `authoredAt` = version `createdAt`, parent = `space:<spaceId>` (the authorization scope).
- **Cursors**: the port cursor is the returned `_links.next` (or the first listing URL of the next
  allowlisted space). Every link is resolved under the base URL and refused unless the origin
  matches and the path is a listing of an allowlisted space; stored cursors are re-validated.
- **Discover**: `GET /spaces/{id}/pages?status=current&sort=-modified-date`; the first page's top
  entry pins the watermark.
- **Changes**: v2 has no modified-since filter, so incremental lists `status=current,trashed`
  sorted by modified date; trashed pages are authoritative deletes; for each page modified at or
  after `since`, `/pages/{id}/versions` supplies every version since then (history where
  retrievable).
- **Reconcile**: current heads of every allowlisted space; missing pages are hidden by the worker.
- **Read**: `GET /pages/{id}?body-format=storage&version=N`; the response must match the page,
  version and listed space, else forbidden (hide). Non-storage representations are malformed.
- **Errors**: 429/503 → rate-limited with Retry-After; other 5xx and timeouts → timeout; 401/403
  → forbidden (never retried); 404 → not-found; 3xx and off-allowlist links → malformed.
- **Authority**: `check` reads as the user once per subject and ref per request (the broker is
  the request) and answers at most the TTL (30 s) old; a failed read or missing user token is `unknown`.
- **Async authority port (#43)**: `SourceAuthority.check` returns a promise and takes the request,
  so the authority reads as the user itself instead of answering `unknown`. Decisions are request-scoped: a later request asks again (spec 005: no cached positive grant is reused across requests), and the recheck before output reads again in its own scope.
  `authorizedView` checks at most 16 revisions at once, so reads do not flood the site. Earlier, the
  port was synchronous and anything `verify` (now removed) had not read was `unknown`.

## Complexity Tracking

None.
