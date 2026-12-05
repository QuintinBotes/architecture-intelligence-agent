---
description: "Task list for 007-github-connector"
---

# Tasks: Read-Only GitHub Connector

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #7 · **Depends on**: #3 (worker), #5 (policy broker)

**Tests**: Required; written first against recorded synthetic responses. Recorded responses never close the live requirement.

## Phase 1: Setup

- [x] T001 Add `scripts/record-github-fixtures.ts` and generate `fixtures/github/recorded.json` (synthetic `x-test/shop`, id 1001, commits A and B with every excluded input kind; genuine Git SHAs)
- [x] T002 [P] Add the replay server `tests/github-server.ts` (127.0.0.1, ephemeral port, per-route overrides)
- [x] T003 [P] Add `src/connectors/http.ts` (`ReadOnlyHttp`: GET/HEAD only, host allowlist, TLS off loopback, allowlisted redirects, timeout)

## Phase 2: Foundational

- [x] T004 `GithubApi` in `src/connectors/github.ts`: installation-token provider interface, API version header, status → `SourceError` (429/secondary/primary limits with wait floor, 403 final, 401 re-mint once, 404, 5xx)
- [x] T005 Add `'unsupported'` to `ErrorClass` in `src/connectors/port.ts`

## Phase 3: User Story 1 - Pinned backfill (P1) 🎯 MVP

- [x] T006 [US1] Test: pinned backfill reads every regular blob or lists it excluded; truncated recursive tree is walked (`tests/github.test.ts`)
- [x] T007 [US1] Test: pinned replay gives identical ledgers
- [x] T008 [US1] Test: a tree that stays truncated is partial
- [x] T009 [US1] Implement `GithubConnector.discover`/`read`: selected-repository allowlist, repository ID check, subtree walk, blob SHA verification, exclusions (oversize, binary, LFS, generated, submodule, symlink, private fork)
- [x] T010 [US1] Worker: `unsupported` quarantined without a coverage gap (`src/worker/worker.ts`)
- [x] T011 [US1] Test and implement `materialize()` + Proofmesh `extractCommit` with execution disabled (FR-005)

## Phase 4: User Story 2 - Changes and deletes (P1)

- [x] T012 [US2] Test: edit, add, rename, delete between pinned commits via per-commit changes
- [x] T013 [US2] Test: missed change recovered by reconcile at the later pin
- [x] T014 [US2] Test: repository removed from the installation (404 or ID mismatch) → reconcile hides all; incremental fails closed
- [x] T015 [US2] Implement `changes` and `reconcile`; merges and capped file lists partial
- [x] T016 [US2] Worker: missing-item hiding needs a complete listing, not zero item failures (`src/worker/worker.ts`)

## Phase 5: User Story 3 - Delegated access (P1)

- [x] T017 [US3] Test: reader allowed, `none` denied, unmapped denied; one request per repository per view; removal between the view and the final check withheld from that request's output (US3 AS2); removal between two requests denied in the second; failure, timeout and user-ID mismatch unknown; an answer older than 30 s asked again (#43)
- [x] T018 [US3] Implement `GithubAuthority` (collaborator permission endpoint, request-scoped decisions, epoch bump on change)

## Phase 6: Bounded failure and read-only proof

- [x] T019 Test: 429/secondary/primary limit → retried with the wait as floor; 403 never retried; 401 re-mint once
- [x] T020 Test: GET only across backfill, incremental, reconcile and an access check; POST refused in code; host allowlist, TLS, off-host redirect, timeout
- [x] T021 [P] Write `docs/support-matrix-github.md` with a test per row; update `docs/traceability.md` R1/R7

## Phase 7: Live verification — BLOCKED

Blocked on: a read-only GitHub App (Contents: read, Metadata: read; selected repositories only) installed on one approved test repository; that repository owner's written approval; and the M3 IAM gate sign-off. None exists today.

- [ ] T022 BLOCKED Build the live installation-token provider (App JWT → installation token, outside `ReadOnlyHttp`) and store its key in the approved secret store
- [ ] T023 BLOCKED Record real responses from the approved test repository into the same layout; rerun every row of the support matrix against them
- [ ] T024 BLOCKED SC-001 on the test repository: pinned replay, edit/move/delete, missed-change recovery, removal during query
- [ ] T025 BLOCKED SC-002: zero write operations in the live source operation log (`ReadOnlyHttp.log` plus GitHub audit log)
- [ ] T026 BLOCKED Delegated access with real users: confirm the permission endpoint reflects SSO enforcement, team and base permissions for the approved org
- [x] T027 CLI path: `archintel worker run` and `restore` take `--connectors <file>` with a `github` scope (token from `tokenEnv`), tested through the CLI against the synthetic server in `tests/purge.restore-connectors.test.ts` and `tests/worker.live-context.test.ts` (#55, #60). The live App installation-token provider stays T022
- [ ] T028 Close issue #7 only after T022–T026 pass

## Dependencies

T001–T005 block stories. US1 → US2 → US3 share `github.ts`; run sequentially. Phase 7 needs the grant, approval and IAM sign-off.
