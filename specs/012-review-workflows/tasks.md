---
description: "Task list for 012-review-workflows"
---

# Tasks: Review Workflows

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #12

**Tests**: Required (constitution VI). Each test task is written first and must fail before its implementation task.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 Record M1 packet bytes for `reviewer` and `sre` before any change (compare after)

## Phase 2: Foundational

- [x] T002 Tests in `tests/workflows.test.ts` for the runner: revocation between build and output recomputes without revoked content (fails: no module)
- [x] T003 `WorkflowContext`, authorized runner with recheck, envelope in `src/workflows/run.ts`

## Phase 3: User Story 1 - Evidence-cited Q&A (P1)

- [x] T004 [US1] Tests (T02): current-state answer cites spans and separates source / declared / deployed-unknown; unanswerable abstains with what evidence would answer; hidden-only question gives the reviewer byte-identical output with the hidden page present or absent
- [x] T005 [US1] `ask` in `src/workflows/run.ts`
- [x] T006 [US1] Tests then `resolveCitation`: visible handle resolves; hidden, nonexistent and wrong-purpose give one public error

## Phase 4: User Story 2 - Drift, impact and options (P1)

- [x] T007 [US2] Tests (T03): fixture comparison keeps both sides, deadline not yet due; `SCOPE_MISMATCH`, `AMBIGUOUS_MAPPING` (mapping version, ambiguous scope name), `PARTIAL`, `NOT_FOUND` for hidden ≡ absent snapshot; alias collision → one `disputed` review row, no false omission; conflicting target styles → `disputed` with both kept
- [x] T008 [US2] Ambiguous alias entities in `src/ingest.ts`; `compareSnapshots` in `src/workflows/compare.ts`
- [x] T009 [US2] Tests (T04): reviewer sees only inferred clients of `Settlement.v1`; sre sees the declared consumer with its declared owner, inferred clients separate
- [x] T010 [US2] `impactOf` in `src/workflows/run.ts`
- [x] T011 [US2] Tests (T05): no constraints → all three requested, no preference; team that cannot operate a broker vs team that cannot wait → different conditional recommendations; no-change plus an alternative, assumptions and experiment on each; no invented numbers
- [x] T012 [US2] `compareOptions` in `src/workflows/compare.ts` (wraps `interactionOptions`, unchanged)

## Phase 5: User Story 3 - History and migration proposals (P2)

- [x] T013 [US3] Tests: as-of before v7 uses v6 only; after v7 uses v7 only; a history-denied grant drops v6
- [x] T014 [US3] `historyAsOf` in `src/workflows/run.ts`
- [x] T015 [US3] Tests (T06): proposal phases in order, all Proposed, frontmatter `status: proposed`, handles resolve
- [x] T016 [US3] `migrationProposal` in `src/workflows/compare.ts`

## Phase 6: User Story 4 - Views (P2)

- [x] T017 [US4] Tests (T06): every node and edge has evidence that resolves; directive and URL text in a mapped name never reaches the Mermaid output
- [x] T018 [US4] `c4Views` in `src/workflows/views.ts`

## Phase 7: CLI and polish

- [x] T019 Test: `archintel workflow ask` under `--permission` without child process equals the in-process result
- [x] T020 `workflow` block in `src/cli.ts` (ask, compare, impact, options, history, migrate, views, cite); argument dispatch in `src/workflows/index.ts`
- [x] T021 Full suite (`ARCHINTEL_PG_URL=… npm test`), typecheck, M1 bytes compared with T001
- [x] T022 [P] Update `docs/traceability.md` R2–R6 rows

## Deferred (named, not built)

- `draftPacket` as a single typed port over all workflows (the M1 packet remains the packet).
- Gold-set scoring for SC-001/SC-002 (feature 013).
- Deployment/person C4 nodes and runtime-backed inventory (no runtime source).
- Model synthesis of answers (feature 014).

## Dependencies

Phase 2 blocks all stories. Options and migration depend on `compareSnapshots`.
