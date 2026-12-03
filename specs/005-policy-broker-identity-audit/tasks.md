---
description: "Task list for 005-policy-broker-identity-audit"
---

# Tasks: Policy Broker, Identity Mapping and Audit Log

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #5 · **Depends on**: #2 (US1)

**Tests**: Required; written first and failing.

## Phase 1: Setup

- [x] T001 Synthetic test key (ES256, derived from a public seed in `fixtures/checkout/idp/idp.ts`, so no private key is stored) and `jwks.json` under `fixtures/checkout/idp/` (marked test-only in a README there)
- [x] T002 [P] Add the `audit_event` table (appended to `TABLES`; RLS via `pgDDL`, verified in `tests/ledger.test.ts`). `principal` and `identity_mapping` tables deferred: no code path reads them in M2 (the fixture authority config holds the admin-verified subject mapping); they arrive with real OIDC at M3

## Phase 2: Foundational

- [x] T003 Write the negative token matrix in `tests/policy.token.test.ts` (expired, nbf future, wrong iss, wrong aud, bad signature, `alg: none`, HS256 confusion, unknown kid, key/alg type mismatch, `crit`, missing sub/exp, malformed, oversized, skew bound)
- [x] T004 Implement `src/policy/token.ts` until T003 passes

## Phase 3: User Story 1 - Verified principal, mapped identity (P1) 🎯 MVP

- [x] T005 [US1] Test: token for t1 with claims naming t2 runs as t1 only (no request body exists in the CLI; tenant claims are the request-supplied tenant); email-sharing accounts are not joined (`tests/policy.broker.test.ts`)
- [x] T006 [US1] Implement `src/policy/identity.ts` (issuer → tenant, immutable subject mapping)
- [x] T007 [US1] Wire CLI `review` to accept `--token <file> --jwks <file>` and derive the principal from it (`--principal` kept for demo and tests); authentication precedes opening the ledger

## Phase 4: User Story 2 - Purpose-aware decisions (P1)

- [x] T008 [US2] Test: retrieve-but-not-export fails closed and writes nothing; unknown/offline/failing → deny; denied vs nonexistent identical publicly via `lookup` in `src/authz.ts` (`tests/policy.broker.test.ts`)
- [x] T009 [US2] Implement `src/policy/broker.ts` with epoch, no grant reuse across requests; route `authorizedView` through it
- [x] T010 [US2] Test: group change mid-request → final check uses the live answer

## Phase 5: User Story 3 - Audit without private text (P2)

- [x] T011 [US3] Test: every request emits allowlisted audit fields only; canary secret appears in no log or audit row (`tests/policy.audit.test.ts`)
- [x] T012 [US3] Implement `src/policy/audit.ts` with per-tenant HMAC handles and 90-day retention (`retainUntil` per event; the purge job is deferred)

## Phase 6: Polish

- [x] T013 [P] Document roles separation (ingest, query, policy, DB owner, provider) in `docs/security-and-privacy.md` implementation notes
- [x] T014 [P] Update `docs/traceability.md` R7 with evidence; the PR closes issue #5

## Dependencies

T003–T004 block stories. Features 004 and 006 depend on US2.
