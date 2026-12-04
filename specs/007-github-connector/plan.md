# Implementation Plan: Read-Only GitHub Connector

**Branch**: `feat/007-github-connector` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #7

## Summary

A `GithubConnector` implementing connector port v1 (`src/connectors/port.ts`) over the GitHub Git
data and commits REST APIs, and a `GithubAuthority` implementing `SourceAuthority` through
GitHub's per-user repository permission. Built and tested only against **recorded synthetic
responses** replayed on 127.0.0.1; live use stays blocked on the GitHub App grant, source-owner
approval and the M3 IAM gate. The existing worker (feature 003) drives it unchanged except for two
coverage rules (below).

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (global `fetch`, `AbortSignal.timeout`).
**Primary Dependencies**: none new.
**Storage**: the existing ledger via the worker; no new tables.
**Testing**: `node:test`; `tests/github-server.ts` replays `fixtures/github/recorded.json` on an ephemeral 127.0.0.1 port with per-test overrides (429, 403, 404, truncation, hangs, redirects).
**Project Type**: library module used by the worker; no CLI command yet (nothing live to run).
**Constraints**: GET only; host allowlist; 1 MiB text cap; ≤5 retries (worker); ≤1000 tree calls and ≤10 commit pages per repository listing; timeouts on every call.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | `ReadOnlyHttp` accepts GET/HEAD only and is tested to send nothing else; token minting (a POST) is outside the connector; App permissions Contents+Metadata read on selected repos | Pass |
| II Evidence first | Revision = commit, bytes verified against the Git blob SHA; excluded inputs listed; truncation is partial, never complete | Pass |
| III Authorize first | Per-caller permission from GitHub; asked once per request, so a later request never reuses a grant; the final check before output asks again, so removal mid-request is caught; a failed answer is unknown (fail closed) | Pass (synthetic); live **blocked** |
| IV No egress | Tests reach only 127.0.0.1; no model involved | Pass |
| V Deterministic | Pinned commits, cursors carry their commit and `since`, stable sort by (time, ID, revision); pinned replay test | Pass |
| VI Test first | Tests per support-matrix row; mocks never close the live requirement (traceability says blocked) | Pass |
| VII Reuse upstream | Code facts from Proofmesh on a materialized local object store; no new extractor | Pass |
| VIII Simplicity | One module + a 40-line HTTP helper; no SDK, no webhook service | Pass |

## Project Structure

```text
src/connectors/
├── http.ts          # ReadOnlyHttp: GET/HEAD only, host allowlist, TLS off loopback, same-allowlist redirects, timeout
├── github.ts        # GithubApi (auth, status → SourceError), GithubConnector, GithubAuthority, materialize()
└── port.ts          # + ErrorClass 'unsupported'
src/worker/worker.ts # unsupported → quarantined, not a coverage gap; missing-hide needs a complete listing, not zero item failures
scripts/record-github-fixtures.ts  # regenerates fixtures/github/recorded.json from a Git-plumbing repository
fixtures/github/recorded.json      # synthetic x-test/shop (id 1001), commits A and B
tests/github-server.ts             # replay server + helpers
tests/github.test.ts               # every support-matrix row
docs/support-matrix-github.md
```

**Structure Decision**: new files under `src/connectors/`; shared-file edits limited to one port type member and two worker lines.

## Design Notes

- **Identity**: `nativeId = <repositoryId>:<path>`, `parent = repo:<repositoryId>`; GitHub's immutable repository ID, checked against `GET /repos/{owner}/{repo}` on every run (a renamed or replaced repository is "removed").
- **Discover**: one pinned commit per repository; `git/trees/{tree}?recursive=1`; if `truncated`, the tree is re-read non-recursively and each subtree walked; still truncated or over budget → `partial`.
- **Read**: tree entry → `git/blobs/{sha}` → base64 decode → Git blob SHA check → exclusions (oversize returns `null` per the port; binary, LFS, generated, submodule, symlink throw `unsupported` and are listed in `excluded`).
- **Changes**: `commits?sha=<pin>&since=<watermark−overlap>` then `commits/{sha}` per commit, oldest first; each file becomes a change at the commit that made it. Merge commits and capped file lists mark the page partial. Compare was rejected: it collapses history into one revision and caps at 300 files with no reliable paging.
- **Reconcile**: listing at the current pin; a repository gone from the installation lists nothing, so the worker hides its items as missing from a complete listing.
- **Rate limits**: 429, 403 with `Retry-After`, 403 with `x-ratelimit-remaining: 0`, or a "secondary rate limit" message → `rate-limited` with the wait as backoff floor; any other 403 → `forbidden` (never retried); 401 → token re-minted once.
- **Delegated access (chosen)**: `GET /repos/{o}/{r}/collaborators/{login}/permission` with the installation token. Rejected alternative: user-to-server tokens (`GET /repos/{o}/{r}` as the user) need a per-user OAuth flow and token storage not yet approved. `check` asks GitHub once per caller and repository per request (the broker is the request) and answers at most 30 s old. Identity joins issuer + subject to GitHub's immutable user ID; a response for a different user ID is unknown.
- **Code facts**: `materialize()` writes fetched blobs with `git hash-object -w --no-filters`, builds a tree through a private index and `commit-tree` (nothing checked out), then `extractCommit` runs Proofmesh in `no_execution` mode.
- **Worker coverage rules changed** (shared file): an `unsupported` read is quarantined without making coverage partial (spec US1 AS1 separates "marked unsupported" from "partial tree"); reconcile's missing-item hiding now requires only a complete listing (`truncated` absent), because one oversize or quarantined item said nothing about whether others still exist and previously blocked hiding deleted paths for the whole scope.

- **Async authority port (#43)**: `SourceAuthority.check` returns a promise and takes the request, so the authority asks GitHub itself instead of answering `unknown`; concurrent checks in one request share the pending answer, so one view asks once per repository. Decisions are request-scoped: a later request asks again (spec 005: no cached positive grant is reused across requests), and the final check before output runs in its own scope, so access removed mid-request is denied there (US3 AS2). Failures and timeouts are still `unknown`. Earlier, the port was synchronous and anything not pre-fetched by `refresh` (now removed) was `unknown`.

## Complexity Tracking

None.
