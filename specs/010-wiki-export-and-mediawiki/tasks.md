---
description: "Task list for 010-wiki-export-and-mediawiki"
---

# Tasks: Governed Wiki Export Adapter

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #10 · **Depends on**: #5 (policy broker)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [x] T001 Add the two-audience format-2 fixture `fixtures/wiki-audience/` (spaces ARC → `arch`, OPS → `ops`; synthetic `x.test` data)

## Phase 2: User Story 1 - Governed export (P1) 🎯 MVP

- [x] T002 [US1] Test SC-001: non-members see nothing for any purpose; members see only their audience; hidden present vs absent gives equal counts (`tests/wiki-export.test.ts`)
- [x] T003 [US1] Test: member cites by page, version, heading and digest; grant and audience must both allow; export-level audience fallback (`tests/wiki-export.test.ts`)
- [x] T004 [US1] Test: ungoverned export or space is ingested but denied to everyone for every purpose, with a limitation (`tests/wiki-export.test.ts`)
- [x] T005 [US1] Test: audience survives the ledger round trip; v1 fixture reads unchanged (`tests/wiki-export.test.ts`)
- [x] T006 [US1] Test reader refusals: unknown/missing format, v1 with audience, malformed audience, path escape, symlinks (file, directory, manifest), missing file, directory as file, duplicate page, duplicate version, non-UTF-8; no error names an item (`tests/wiki-export.test.ts`)
- [x] T007 [US1] Test oversize (>1 MiB): flagged, not read, history kept, current unavailable (`tests/wiki-export.test.ts`)
- [x] T008 [US1] Implement format 2, audience and hardening in `src/sources/wiki-export.ts`
- [x] T009 [US1] Persist the audience as a second item parent and record oversize/ungoverned limitations in `src/ingest.ts`
- [x] T010 [US1] `SourceRef.audience` in `sourceRef`; `FixtureAuthority` requires grant AND audience in `src/authz.ts`
- [x] T011 [US1] Verify M1 packet bytes unchanged (demo output diffed for reviewer and sre) and the full suite passes

## Phase 3: User Story 2 - Native MediaWiki (P3)

- [x] T012 [US2] #24: `src/connectors/mediawiki.ts` (connector port + `MediaWikiAuthority`), `src/extract/wikitext.ts` (`mw1`), `connectorFor` kind `mediawiki`; redirect, move and suppressed-revision fixtures in `tests/mediawiki.test.ts` against `tests/mediawiki-server.ts` (synthetic responses only)

## Phase 4: Polish

- [x] T013 [P] Update `docs/traceability.md` R1/R7 and the wiki rows of `docs/ingestion-spec.md`

## Dependencies

T001 blocks T002–T007; tests precede T008–T010.
