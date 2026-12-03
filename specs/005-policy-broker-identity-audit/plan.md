# Implementation Plan: Policy Broker, Identity Mapping and Audit Log

**Branch**: `005-policy-broker-identity-audit` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #5

## Summary

Turn today's `SourceAuthority` port and `FixtureAuthority` (`src/authz.ts`) into a policy broker:
verify a signed token (issuer, audience, subject, expiry) with `node:crypto` against a JWKS,
resolve the tenant from the issuer (never from the request), map the subject to source identities
by immutable ID, decide per item/revision/purpose with an epoch, and write allowlisted audit events.
A fixture identity provider (local key pair, JWKS file) drives the tests; real OIDC arrives at the
M3 IAM gate.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new (`node:crypto` verifies RS256/ES256 JWTs; no JWT library).
**Storage**: `principal`, `identity_mapping`, `decision` (short-lived), `audit_event` tables.
**Testing**: `node:test`; token fixtures (valid, expired, wrong audience, wrong issuer, unsigned, `alg: none`, skewed clock), canary secret scan of logs.
**Constraints**: unknown = deny; no positive grant reuse across requests; audit fields from `docs/operations.md` only.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Broker only reads authority | Pass |
| II Evidence first | n/a | Pass |
| III Authorize first | Single path for decisions; denied ≡ not found publicly | Pass |
| IV No egress | Fixture IdP local; JWKS read from file in M2 | Pass |
| V Deterministic | Injected clock for expiry tests | Pass |
| VI Test first | Negative token matrix first | Pass |
| VII Reuse upstream | n/a | Pass |
| VIII Simplicity | Hand-verify JWT with `node:crypto` (small, audited scope) | Pass with note |

## Project Structure

```text
src/policy/
├── token.ts        # parse + verify JWT: alg allowlist, kid → JWKS key, iss/aud/exp/nbf with bounded skew
├── identity.ts     # issuer → tenant; (issuer, subject) → source mappings; never email
├── broker.ts       # decide(principal, ref, revision, purpose) → allow|deny|unknown + epoch; unknown → deny
└── audit.ts        # allowlisted fields, pseudonymous handles (HMAC per tenant), no private text
src/authz.ts        # FixtureAuthority becomes one SourceAuthority behind the broker
fixtures/checkout/idp/       # test key pair + jwks.json (synthetic, test-only)
tests/policy.token.test.ts
tests/policy.broker.test.ts
tests/policy.audit.test.ts
```

**Structure Decision**: New `policy/` module; `authz.ts` keeps `authorizedView` and calls the broker.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| Own JWT verification (~80 lines) instead of a library | Constitution VIII prefers stdlib; scope is verify-only with an alg allowlist | A library adds a dependency for a small verify path; revisit if JWE or rotation complexity appears |
