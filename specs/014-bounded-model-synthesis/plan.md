# Implementation Plan: Bounded Model Synthesis

**Branch**: `feat/014-bounded-synthesis` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #14

**Input**: Feature specification from `/specs/014-bounded-model-synthesis/spec.md`

**Status**: Everything that does not need the ADR-007 egress decision is built; egress is off by
default and no approval record exists, so no provider can be constructed. Live use stays blocked.

## Summary

An optional synthesis step after the deterministic packet (`synthesis: 'off' | 'approved'`,
default `off`). With it off the packet is byte-identical to today and nothing is sent. With it
`approved`, an egress gate intersects the ADR-007 approval record (provider contract, region,
classification) with a per-span `send-to-approved-model` broker decision; only redacted span text
and opaque `E<n>` handles reach a `ProviderPort`. Output is validated against the `synthesize`
contract (no extra fields, known handles only, no unsupported observed/runtime assertion, no
active content); one bounded repair, then the template fallback with `partial` status. A
per-request deadline and a spend cap (failures charged) route to the same fallback.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping), as ADR-011.
**Primary Dependencies**: none new; `fetch` only inside `HttpsProvider`.
**Storage**: none; an approval record is passed in by the caller (none exists in the repository).
**Testing**: `node:test` (`tests/synthesis.test.ts`) with `MockProvider`; a child process under
`--permission` without `--allow-net` for the no-network proof.
**Project Type**: library step beside `reviewPacket` (CLI wiring deferred, see below).
**Constraints**: M1 packet bytes unchanged with the flag off; no vendor chosen; no credentials.
**Scale/Scope**: ≤2 provider calls per request (answer + one repair), output ≤64 KiB, ≤20 items
per list, ≤600 characters per string.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Model has no tools; output lands only in local `synthesis.json` | Pass |
| II Evidence first | Every assertion cites known handles; `observed` needs observed-claim spans; runtime/production language needs production observed evidence, which no fixture has | Pass |
| III Authorize first | Gate works on the authorized view, asks the broker per span for `send-to-approved-model`; recheck after the model returns, else recompute from still-authorized inputs | Pass |
| IV No egress by default | Flag defaults `off`; `HttpsProvider` refuses to construct without a valid approval; tests prove zero payloads and no network | Pass (live use blocked on ADR-007) |
| V Deterministic | Off path unchanged; fallback output deterministic; model output recorded with processor, region and prompt version | Pass |
| VI Test first | `tests/synthesis.test.ts` written before `src/synthesis/`, names T06/T09/T11, R6/R7 | Pass |
| VII Reuse upstream | No upstream capability needed | Pass |
| VIII Simplicity | Four small files, no dependency, bounded calls, sizes and time | Pass |

## Project Structure

```text
src/synthesis/provider.ts   # ProviderPort, approval record check, HttpsProvider (refuses without approval), MockProvider
src/synthesis/egress.ts     # redaction (secrets, canaries, URLs, paths) and the egress gate
src/synthesis/validate.ts   # `synthesize` output validator
src/synthesis/index.ts      # Budget, reviewWithSynthesis (flag, deadline, repair, fallback, recheck)
tests/synthesis.test.ts
```

`src/packet.ts` is unchanged: the step wraps `reviewPacket` (synchronous) instead of adding an
async hook to it.

## Design Notes

- **Approval record** (ADR-007): `processor`, `region`, `purpose: send-to-approved-model`,
  `classifications`, `spendCapUsd`, `perCallMaxUsd`, `endpoint` (https, host in
  `endpointHosts`), optional `pathAllowlist`, `approvedBy` {security, privacy, procurement,
  dataOwner}, `expiresAt`. Unknown fields reject the record.
- **Gate**: contract valid and matching the provider's processor and host ∩ approval region in
  the caller's `allowedRegions` ∩ per-span revision classification in the approval ∩ broker
  `send-to-approved-model` allow. Any whole-request failure or zero allowed spans: no payload.
  Withheld spans make the result `partial`.
- **Payload**: fixed instructions, task, redacted constraints, `{handle, text}` per span where text
  is the visible claims the span supports (the ledger stores digests, not bodies). No titles,
  locators, URLs or tools.
- **Budget**: before each call, `spent + perCallMaxUsd ≤ min(cap, approval.spendCapUsd)`; success
  charges the reported cost (else the reserve), failure and timeout charge the reserve.
- **Result**: `synthesis.json` (`status: model | fallback`, `partial`, `reason`, items) is added
  and the manifest names the processor or `none`; template files are the fallback.

## Deferred (named, not built)

- CLI flag on `archintel review` (left to feature 015 interfaces to avoid a parallel edit; the
  library flag is the contract).
- Provider adapter, credentials, egress proxy and cost reporting: need the ADR-007 decision.
- Prose in `proposal.md` from model output: model text stays in `synthesis.json` until reviewed.

## Complexity Tracking

None.
