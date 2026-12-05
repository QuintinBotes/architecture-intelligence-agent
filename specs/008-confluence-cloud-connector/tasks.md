---
description: "Task list for 008-confluence-cloud-connector"
---

# Tasks: Read-Only Confluence Cloud Connector

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #8 · **Depends on**: #3 (worker), #5 (policy broker)

**Tests**: Required; written first against a local recorded-response server. No real Atlassian
site, tenant or token is used. Live tasks are **BLOCKED** and stay unchecked.

## Phase 1: Setup

- [x] T001 Synthetic site fixture `fixtures/confluence/site.json` and storage bodies `fixtures/confluence/bodies/*.xml` (`acme.x.test`, synthetic IDs, groups, restrictions and tokens)
- [x] T002 [P] Recorded-response server `tests/confluence-server.ts` (`node:http`, 127.0.0.1, ephemeral port): v2 space-page listing, page, page-versions with opaque cursors; inherited restrictions; request log; fault plan; `.x.test` lookup
- [x] T003 [P] GET-only client `src/connectors/http.ts`: host allowlist, no redirects, timeout, size cap, Retry-After parsing

## Phase 2: Foundational

- [x] T004 Storage → canonical text converter `src/extract/storage.ts` (`cfs1`), with one test per matrix row in `tests/confluence.storage.test.ts` (CF-03…CF-20)
- [x] T005 Support matrix `docs/support-matrix-confluence.md` (body representations, elements, macros, sync behavior, limits)

## Phase 3: User Story 1 - Versioned page import (P1) 🎯 MVP

- [x] T006 [US1] Test: backfill of allowlisted spaces follows returned cursors only; citations resolve to page + version + heading + digest (CF-01, T01) in `tests/confluence.test.ts`
- [x] T007 [US1] Test: pinned replay gives an identical ledger
- [x] T008 [US1] Test: edit stores every version since the watermark; old versions stay (CF-22, T03); missed change recovered by reconcile (T09)
- [x] T009 [US1] Test: move across spaces → hidden for a fresh decision (CF-23); move off the allowlist and archive → hidden pending confirmation; trash → deleted (CF-21, T12)
- [x] T010 [US1] Test: cursor link off host/path refused and never followed; tampered stored cursor refused (CF-25, FR-002)
- [x] T011 [US1] Test: 429 + Retry-After honored (CF-30); 403 never retried, one credential (T07); non-storage body refused (CF-02); oversize quarantined (CF-26); bounded version walk (CF-27); page size (CF-28); redirect/timeout/http refused (CF-29); GET-only and no comments/attachments (CF-24, SC-002); macros labeled (CF-14)
- [x] T012 [US1] Implement `ConfluenceConnector` in `src/connectors/confluence.ts` (port v1: capabilities, discover, read, authorize, changes, reconcile) with OAuth/API-token providers

## Phase 4: User Story 2 - Inherited restrictions (P1)

- [x] T013 [US2] Test: nested page under a restricted parent denied by the user's own delegated read (US2-1, T07)
- [x] T014 [US2] Test: restriction added mid-request is seen by the recheck before output, and one added between requests is denied in the next (#43); group removed from a space removes its content (US2-2)
- [x] T015 [US2] Test: outage, missing user token, unverified ref and expired decision are `unknown`; purpose policy denies; moved page denied
- [x] T016 [US2] Implement `ConfluenceAuthority` (`SourceAuthority`) in `src/connectors/confluence.ts`

## Phase 5: Polish

- [x] T017 Update `docs/traceability.md` R1/R7: built against recorded responses; live blocked

## Phase 6: Live verification — BLOCKED

Blocked on a read-only `read:page:confluence` grant for an approved test space, source-owner
approval and the M3 IAM gate. None of these may be checked against the synthetic server.

- [ ] T018 BLOCKED: obtain the grant (only `read:page:confluence`, plus whatever the space listing needs, recorded with justification) and source-owner + IAM approval
- [ ] T019 BLOCKED: record real (scrubbed) v2 responses for the test space and diff their shape against `tests/confluence-server.ts` (status filter syntax `status=current,trashed`, `sort` values, `_links.next` form incl. the OAuth gateway prefix, `version` query on page reads, 404 vs 403 for restricted pages, trashed-page listing)
- [ ] T020 BLOCKED: SC-001 on the test space — pinned replay, inherited restriction via delegated reads, removal during query, edit/move/delete, missed-change recovery
- [ ] T021 BLOCKED: confirm whether a move creates a version or changes the listing's modified date (today moves are found by reconcile only)
- [ ] T022 BLOCKED: confirm 429/Retry-After and 503 behavior on the real rate limiter; tune page size and version walk bound
- [ ] T023 BLOCKED: SC-002 — zero write operations in the source operation log (audit log on the test site)
- [x] T024 CLI/worker entry point: `archintel worker run` and `restore` take `--connectors <file>` with a `confluence` scope (token from `tokenEnv`), tested against the synthetic server in `tests/purge.restore-connectors.test.ts` and `tests/worker.live-context.test.ts` (#55, #60). A real grant and its token provider stay T018

## Dependencies

T001–T005 block the stories. US1 → US2 (the authority test uses a synced ledger). Phase 6 waits on approvals.
