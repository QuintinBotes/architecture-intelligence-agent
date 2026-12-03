---
description: "Task list for 006-authorized-retrieval"
---

# Tasks: Authorized Lexical Retrieval and Bounded Edge Queries

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #6 · **Depends on**: #2 (US1), #5 (US2)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [ ] T001 Add `span_token` table via additive migration; populate it during ingest
- [ ] T002 [P] Implement `src/retrieval/tokenize.ts` with unit tests

## Phase 2: Foundational

- [ ] T003 Add retrieval fixture questions (answerable, unanswerable, hidden-duplicate) to `fixtures/checkout/questions.json`

## Phase 3: User Story 1 - Evidence search (P1) 🎯 MVP

- [ ] T004 [US1] Test: hidden identical document present vs absent → identical IDs, ranking, counts, snippets (`tests/retrieval.noninterference.test.ts`)
- [ ] T005 [US1] Test: results carry locator, kind, scope, coverage; limit ≤12; denied ≡ nonexistent handle
- [ ] T006 [US1] Implement `src/retrieval/lexical.ts` (preselect → authorize → BM25 on authorized set → cap)
- [ ] T007 [US1] Add `archintel query --concern <text>` to `src/cli.ts` (query step, no subprocess)

## Phase 4: User Story 2 - Bounded impact paths (P1)

- [ ] T008 [US2] Test: path through a denied node is absent with no count/boundary/truncation hint; cycle terminates; ≤2 hops (`tests/retrieval.paths.test.ts`)
- [ ] T009 [US2] Implement `src/retrieval/edges.ts`; make `impact()` in `src/analysis.ts` delegate to it
- [ ] T010 [US2] Test: inferred edges labeled separately from observed and declared

## Phase 5: User Story 3 - Retrieval baseline (P3)

- [ ] T011 [US3] Record recall@10, MRR and cold/warm latency to `build/eval/retrieval-baseline.json` (`tests/retrieval.baseline.test.ts`)

## Phase 6: Polish

- [ ] T012 [P] Update `docs/traceability.md` R4/R10 with evidence; close issue #6

## Dependencies

T001–T003 block stories. US2 independent of US1 after Phase 2.
