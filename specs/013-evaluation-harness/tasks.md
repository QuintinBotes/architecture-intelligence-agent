---
description: "Task list for 013-evaluation-harness"
---

# Tasks: Evaluation Harness and Gold Corpus

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #13

**Tests**: Required (constitution VI). Test tasks are written first and fail before implementation.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 [P] Add synthetic systems `fixtures/checkout-sync`, `fixtures/checkout-restricted`, `fixtures/checkout-unserved` (variants of `fixtures/checkout`)
- [x] T002 [P] Create `eval/corpus/v1/{dev,heldout}/` and `src/eval/`

## Phase 2: Foundational

- [x] T003 Write `tests/eval.test.ts`: corpus shape, dev and held-out runs pass, leak blocks with exit 1, zero-applicable gate is `not run`, versions recorded, no `src/` module outside `src/eval/` reads `eval/` (fails: no harness)

**Checkpoint**: tests exist and fail.

## Phase 3: User Story 1 - Deterministic gate run (P1) 🎯 MVP

- [x] T004 [US1] `loadCases` with manifest validation in `src/eval/harness.ts`
- [x] T005 [US1] `outcome`: run `reviewPacket` for the case principal on a shared per-system ingest; classify answered/abstained/refused
- [x] T006 [US1] `grade`: schema, citation integrity, confidentiality, tuples, alternatives, abstention
- [x] T007 [US1] `summarize`: per-gate n/d, Wilson interval, splits by workflow/source/system, `not run`, `blocked`
- [x] T008 [US1] Record dataset digest, model `none`, prompt `none`, parser, rules, catalog, policy, schema versions
- [x] T009 [US1] `archintel eval run` in `src/cli.ts` (one block, one usage line); exit 1 when blocked
- [x] T010 [US1] CI step after the demo in `.github/workflows/ci.yml`: `eval run --split dev`

## Phase 4: User Story 2 - Gold corpus (P1)

- [x] T011 [US2] 6 dev cases (systems `checkout`, `checkout-sync`) under `eval/corpus/v1/dev/`
- [x] T012 [US2] 6 held-out cases (systems `checkout-restricted`, `checkout-unserved`), ≥2 unanswerable; ≥2 conflicting overall
- [x] T013 [P] [US2] Two-annotator adjudication template with explicit `ambiguous` outcome in `eval/adjudication.md`
- [x] T014 [US2] Gold isolation test: synthesis modules never import or read `eval/`

## Phase 5: Polish

- [x] T015 [P] `docs/traceability.md` evaluation harness row; README quickstart line
- [x] T016 Open PR closing #13

## Deferred (named, not built)

- Pilot target: 120 questions across 12 systems (SC-001); T01–T14 coverage beyond the seed.
- FR-004 three repeats and sealed held-out storage: no model or prompt exists yet (feature 014).
- Retrieval, pattern quality, interactivity/cost and human value gates: reported `not run`.
- Human study (US3).

## Dependencies

T001–T003 before Phase 3. T004–T008 before T009–T012. T014 is part of T003.
