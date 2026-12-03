---
description: "Task list for 017-release-report-traceability"
---

# Tasks: Release Report and Traceability Closure

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #17

**Tests**: Required; written first.

## Phase 1: User Story 1 - Generated, not hand-edited, status (P1) 🎯 MVP

- [x] T001 [US1] Test: JUnit parsing (escaped names, failures, skips, suites); a failing mapped test flips its row to failed; mock-only and partial ceilings never pass; a blocked row shows its blocker's owner and link; evidence that matched no test caps the row at partial; a permission row's failure fails the release whatever else passed (FR-003); sign-offs print `not recorded` (`tests/release-report.test.ts`)
- [x] T002 [US1] Test: map coverage: every `tests/*.test.ts` is mapped, every evidence file exists, every requirement row of `docs/traceability.md` has a map row, every blocker has an owner and a link (FR-001, SC-001)
- [x] T003 [US1] `docs/requirements.json`: rows for R1–R11 (R1 split into core, GitHub, Confluence and wiki export; R6 model synthesis separate), evaluation, investment and privacy, with evidence, ceilings and blockers from `docs/traceability.md`
- [x] T004 [US1] Implement `scripts/release-report.ts` (parse JUnit, status rules, build metadata: commit and dirty flag, Node, Proofmesh pin, fixture and corpus digests, demo manifest versions; Markdown and JSON)
- [x] T005 [US1] CI `check` job: JUnit reporter beside the spec reporter on the test step; generate after the demo even when tests fail; upload `release-report` artifact (actions pinned by SHA)

## Phase 2: User Story 2 - Adoption decision inputs (P2)

- [x] T006 [US2] Investment and privacy rows carry the adoption inputs (paired review, pilot latency/cost, data-flow review) as blockers with owners, so the report shows them blocked until M5 results exist
- [ ] T007 [US2] Paired-review results, pilot latency/cost and the proceed / buy / stop inputs: blocked on the M5 pilot (named service owner, live sources)

## Phase 3: Polish

- [x] T008 [P] README "Release report" section; `docs/traceability.md` points at the generated report
- [ ] T009 Sign-offs (policy, requirements matrix) recorded by a human in `docs/requirements.json`

## Dependencies

T001–T002 before T003–T004. T005 needs T004. Closing a blocker is a reviewed edit to
`docs/requirements.json` that removes it; the next build's report then reflects the tests alone.
