---
description: "Task list for 005-policy-broker-identity-audit"
---

# Tasks: Policy Broker, Identity Mapping and Audit Log

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #5 · **Depends on**: #2 (US1)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [ ] T001 Generate a synthetic test key pair and `jwks.json` under `fixtures/checkout/idp/` (marked test-only in a README there)
- [ ] T002 [P] Add `principal`, `identity_mapping`, `audit_event` tables via additive migration

## Phase 2: Foundational

- [ ] T003 Write the negative token matrix in `tests/policy.token.test.ts` (expired, nbf future, wrong iss, wrong aud, bad signature, `alg: none`, unknown kid, skew bound)
- [ ] T004 Implement `src/policy/token.ts` until T003 passes

## Phase 3: User Story 1 - Verified principal, mapped identity (P1) 🎯 MVP

- [ ] T005 [US1] Test: token for t1 with body naming t2 runs as t1 only; email-sharing accounts are not joined (`tests/policy.broker.test.ts`)
- [ ] T006 [US1] Implement `src/policy/identity.ts` (issuer → tenant, immutable subject mapping)
- [ ] T007 [US1] Wire CLI `review` to accept `--token` and derive the principal from it

## Phase 4: User Story 2 - Purpose-aware decisions (P1)

- [ ] T008 [US2] Test: retrieve-but-not-export fails closed and writes nothing; unknown/offline → deny; denied vs nonexistent identical publicly
- [ ] T009 [US2] Implement `src/policy/broker.ts` with epoch, no grant reuse across requests; route `authorizedView` through it
- [ ] T010 [US2] Test: group change mid-request → final check uses the live answer

## Phase 5: User Story 3 - Audit without private text (P2)

- [ ] T011 [US3] Test: every request emits allowlisted audit fields only; canary secret appears in no log or audit row (`tests/policy.audit.test.ts`)
- [ ] T012 [US3] Implement `src/policy/audit.ts` with per-tenant HMAC handles and 90-day retention setting

## Phase 6: Polish

- [ ] T013 [P] Document roles separation (ingest, query, policy, DB owner, provider) in `docs/security-and-privacy.md` implementation notes
- [ ] T014 [P] Update `docs/traceability.md` R7 with evidence; close issue #5

## Dependencies

T003–T004 block stories. Features 004 and 006 depend on US2.
