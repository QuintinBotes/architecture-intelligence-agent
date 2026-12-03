---
description: "Task list for 006-authorized-retrieval"
---

# Tasks: Authorized Lexical Retrieval and Bounded Edge Queries

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #6 · **Depends on**: #2 (US1), #5 (US2)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [x] T001 ~~Add `span_token` table~~ Not needed: the index is built in memory from the authorized view per request (plan.md Storage); no schema change
- [x] T002 [P] Implement `tokenize` in `src/retrieval/lexical.ts` with a unit test (`tests/retrieval.noninterference.test.ts`)

## Phase 2: Foundational

- [x] T003 Add retrieval fixture questions (answerable, unanswerable, hidden-duplicate) to `fixtures/checkout/questions.json`

## Phase 3: User Story 1 - Evidence search (P1) 🎯 MVP

- [x] T004 [US1] Test: hidden identical document present vs absent → identical IDs, ranking, counts, snippets (`tests/retrieval.noninterference.test.ts`)
- [x] T005 [US1] Test: results carry locator, kind, scope, coverage; limit ≤12; denied ≡ nonexistent snapshot; outage yields no content (`tests/retrieval.noninterference.test.ts`)
- [x] T006 [US1] Implement `src/retrieval/lexical.ts` (authorized view → in-memory index → BM25 on authorized set → cap)
- [x] T007 [US1] Add `archintel query --ledger --authority --principal --concern <text>` to `src/cli.ts` (query step, no subprocess; tested under `--permission`)

## Phase 4: User Story 2 - Bounded impact paths (P1)

- [x] T008 [US2] Test: path through a denied node is absent with no count/boundary/truncation hint; cycle terminates; ≤2 hops (`tests/retrieval.paths.test.ts`)
- [x] T009 [US2] Implement `src/retrieval/edges.ts`; make `impact()` in `src/analysis.ts` delegate to it
- [x] T010 [US2] Test: inferred edges labeled separately from observed and declared (`tests/retrieval.paths.test.ts`)

## Phase 5: User Story 3 - Retrieval baseline (P3)

- [x] T011 [US3] Record recall@10, MRR and cold/warm latency to `build/eval/retrieval-baseline.json` (`tests/retrieval.baseline.test.ts`)

## Phase 6: Polish

- [x] T012 [P] Update `docs/traceability.md` R4/R10 with evidence; close issue #6 (via the PR)

## Dependencies

T001–T003 block stories. US2 independent of US1 after Phase 2.
