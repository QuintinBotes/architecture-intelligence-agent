---
description: "Task list for 011-pattern-catalog-gates"
---

# Tasks: Extensible Pattern Catalog with Describe/Detect/Recommend Gates

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #11

**Tests**: Required (constitution VI). Each test task is written first and must fail before its implementation task.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Setup

- [x] T001 Create `catalog/gates.json` (unknot defaults D=experimental, E/R=disabled; pub/sub detect=experimental)
- [x] T002 [P] Write T08 fixtures in `fixtures/patterns/messaging.publish-subscribe/` (positive, misleading-negative with CQRS-like and event-like names over CRUD calls, insufficient, hybrid, unseen-naming)
- [x] T003 [P] Write custom pack cards in `fixtures/patterns/packs/acme/` (one valid, invalid ones)

## Phase 2: Foundational

- [x] T004 Tests in `tests/catalog.test.ts` for FR-001 gates from the gate file, card validator over all 266 vendored cards (fails: no implementation)
- [x] T005 Gate loading, schema-subset validator and `Gate = disabled|experimental|enabled` in `src/catalog.ts`

## Phase 3: User Story 1 - No forced match (P1)

- [x] T006 [US1] Tests: each T08 fixture gives its expected outcome; misleading names → no match; hybrid → coexisting hypotheses with evidence and counterevidence; unknown → abstain (`tests/catalog.test.ts`)
- [x] T007 [US1] Detector framework and publish-subscribe detector in `src/detect.ts`
- [x] T008 [US1] Test: detector runs over the checkout fixture's authorized view and abstains (one visible subscriber)

## Phase 4: User Story 2 - Capability gates (P1)

- [x] T009 [US2] Tests: disabled capability → `not-supported`, never absent/no-match; promotion refused without all five fixture kinds, with <20 held-out predictions or <90% precision; every non-disabled gate in `catalog/gates.json` passes the check
- [x] T010 [US2] `promotionCheck` and `evaluateFixtures` in `src/catalog.ts` / `src/detect.ts`
- [x] T011 [US2] Tests then implementation: `catalogReport` JSON/Markdown deterministic, from gate state; `archintel catalog report` block in `src/cli.ts`

## Phase 5: User Story 3 - Custom packs (P2)

- [x] T012 [US3] Tests: pack loads namespaced and describe-only; invalid cards rejected with reasons; reserved `unknot` namespace refused
- [x] T013 [US3] `loadPacks` in `src/catalog.ts`; `loadCatalog` includes `catalog/packs/` when present

## Phase 6: Polish

- [x] T014 Run `tests/m1.test.ts` unchanged, full suite and typecheck
- [x] T015 [P] Update `docs/traceability.md` R8 row

## Deferred (named, not built)

- Recommend capability API (gates exist, all `disabled`; `interactionOptions` already cites cards with no-change option).
- Held-out evaluation sets (none exist, so no detector can reach `enabled`).
- Other starter detectors (modular monolith, hexagonal, CQRS, strangler) and catalog steward sign-off workflow.

## Dependencies

Phase 2 blocks all stories. US1 before US2 (promotion evaluates detector fixtures).
