---
description: "Task list for 014-bounded-model-synthesis"
---

# Tasks: Bounded Model Synthesis

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #14

**Tests**: Required (constitution VI). Each test task is written first and must fail before its implementation task.

## Format: `[ID] [P?] [Story] Description`

## Phase 1: Foundational

- [x] T001 Tests in `tests/synthesis.test.ts`: approval record checks (missing, extra field, expired, non-https, host not allowlisted, missing approver) and `HttpsProvider` refusing to construct
- [x] T002 `ProviderPort`, `approvalErrors`, `HttpsProvider`, `MockProvider` in `src/synthesis/provider.ts`

## Phase 2: User Story 1 - Off by default (P1)

- [x] T003 [US1] Tests (SC-001, R6/R7): flag off → files byte-identical to `reviewPacket`, zero payloads, `fetch` never called; `approved` without approval, without the model purpose, with a disallowed region, classification or processor → zero payloads and template output
- [x] T004 [US1] Test: child process under `--permission` without `--allow-net` runs both flags with no approval; output equals in-process templates; only `src/synthesis/provider.ts` names a network API
- [x] T005 [US1] Egress gate and redaction in `src/synthesis/egress.ts`; `reviewWithSynthesis` with the flag in `src/synthesis/index.ts`

## Phase 3: User Story 2 - Validated synthesis (P2)

- [x] T006 [US2] Tests (T06, FR-003): validator rejects extra fields, unknown handles (premise or text), unsupported observed/runtime assertions, URLs and diagram directives, oversize; accepts a valid answer
- [x] T007 [US2] Validator in `src/synthesis/validate.ts`
- [x] T008 [US2] Tests (T11, FR-002): payload holds only handles and redacted text, no hidden or restricted material, URL, secret canary or file path; an injected span changes no instruction, tool or file set
- [x] T009 [US2] Tests (T06/T09): malformed → one repair → accepted; malformed twice → fallback `partial`; timeout → fallback; spend cap → no call; failure charged so no repair past the cap; revocation during synthesis → recomputed fallback
- [x] T010 [US2] Repair, deadline, budget and post-synthesis recheck in `src/synthesis/index.ts`

## Phase 4: Polish

- [x] T011 Run `tests/m1.test.ts` unchanged, full suite (PostgreSQL) and typecheck
- [x] T012 [P] Update `docs/traceability.md` R6/R7 rows

## Deferred (named, not built)

- `archintel review --synthesis` CLI flag (feature 015).
- Real provider adapter, credentials, egress proxy, live cost reporting and SC-002 measurements: blocked on the ADR-007 decision.
