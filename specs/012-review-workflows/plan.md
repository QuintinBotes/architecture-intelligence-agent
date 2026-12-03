# Implementation Plan: Review Workflows

**Branch**: `feat/012-review-workflows` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #12

**Input**: Feature specification from `/specs/012-review-workflows/spec.md`

## Summary

Eight typed, template-only workflow operations in `src/workflows/`, each run by one runner that
builds the authorized view, computes, then rechecks every view revision before returning
(recompute up to three times, else `UNAVAILABLE`), as `reviewPacket` does. Operations: `ask`
(evidence-cited Q&A over `queryEvidence`, sorted into source evidence / declared intent /
deployed behavior, abstaining with what evidence would answer), `compareSnapshots` (wraps
`compare` with the contract's `SCOPE_MISMATCH`, `PARTIAL`, `AMBIGUOUS_MAPPING` errors,
ambiguous-alias rows merged into review-required `disputed` rows, conflicting target styles kept
side by side, typed deadline), `impactOf` (`impactPaths` split into supported paths with declared
owners and inferred clients), `compareOptions` (wraps `interactionOptions` without changing it,
adds constraint fit, assumptions, a discriminating experiment and a conditional recommendation),
`historyAsOf`, `migrationProposal`, `c4Views` and `resolveCitation`. One `workflow` CLI block
authenticates like `review` and spawns no process. M1 packet bytes are unchanged.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping), as ADR-011.
**Primary Dependencies**: none new.
**Storage**: reads the ledger through `loadIngest`; writes only local files or stdout.
**Testing**: `node:test` in `tests/workflows.test.ts` on `fixtures/checkout` and copied variants.
**Project Type**: CLI plus library.
**Constraints**: no model, no network, no subprocess on the query path; denied ≡ nonexistent;
no invented numbers or dates; M1 packet bytes unchanged.
**Scale/Scope**: pilot corpora; hops ≤2, evidence hits ≤12 (existing bounds).

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Outputs are JSON on stdout or local files via `writeOutput`; proposal and ADR text marked Proposed | Pass |
| II Evidence first | Every statement, row, path, node and edge carries span handles; deployed behavior stays unknown without runtime evidence; conflicts kept as `disputed` with both sides | Pass |
| III Authorize first | All operations run on `authorizedView` with a recheck before return; `resolveCitation` rechecks requester, revision and purpose; missing and denied give one public error | Pass |
| IV No egress | Templates only; no model call | Pass |
| V Deterministic | IDs from `hid`, `requestId` derived from inputs, sorted output, no clock | Pass |
| VI Test first | `tests/workflows.test.ts` names T02–T06 and fails before `src/workflows/` exists | Pass |
| VII Reuse upstream | Reuses `compare`, `interactionOptions`, `queryEvidence`, `walkPaths`/`impactPaths`, `claimsIn` | Pass |
| VIII Simplicity | Four small source files, one CLI block, no new store or dependency; constraint values are small enums | Pass |

## Project Structure

```text
src/workflows/run.ts       # WorkflowContext, authorized runner, envelope, statement helpers, ask, historyAsOf, impactOf, resolveCitation
src/workflows/compare.ts   # compareSnapshots, compareOptions, migrationProposal
src/workflows/views.ts     # c4Views (Mermaid context and container)
src/workflows/index.ts     # CLI argument dispatch (`runWorkflow`); defaults from the run record
src/ingest.ts              # alias collisions become `ambiguous:` entities instead of last-wins (R3)
src/render.ts              # export existing `safe` label sanitizer (no byte change)
src/packet.ts              # export `scenarioSnapshots` (moved, no byte change)
src/policy/audit.ts        # audit operation `workflow` (additive)
src/cli.ts                 # one `workflow` block + usage lines
tests/workflows.test.ts
```

## Design Notes

- **Purposes**: read-only answers (`ask`, `compare`, `impact`, `options`, `history`) need
  `retrieve` + `cite`; drafts meant to leave (`migrate`, `views`) also need `export`.
- **compareSnapshots**: snapshot not in the view → `NOT_FOUND` (same text for hidden and absent).
  Scope is an entity ID or a name; a name matching more than one visible entity, or an
  `ambiguous:` entity, → `AMBIGUOUS_MAPPING`; a `mappingVersion` other than the ingest's →
  `AMBIGUOUS_MAPPING`; scope absent from either snapshot → `SCOPE_MISMATCH`; a visible snapshot
  revision with partial coverage or a snapshot redacted since capture → `PARTIAL`. Partial
  relative to hidden material is not reported (no counts).
- **Ambiguous aliases**: ingest maps an alias claimed by two mappings to
  `ambiguous:<id1>|<id2>`. Rows whose interaction ends overlap after expanding those candidates
  merge into one `disputed` row with both sides and `requiresReview: true`, so no false omission.
- **Options**: constraints `lossTolerance: zero|bounded`, `latencyBudget:
  can-wait-for-dependency|cannot-wait-for-dependency`, `teamCapacity:
  can-operate-broker|cannot-operate-broker`. Each option gets `fit` (`meets|excluded|unknown`)
  with reasons; the recommendation is conditional and names the preferred option only when all
  three are supplied and one option fits; numbers are never produced.
- **History**: per item, the latest authorized revision authored at or before `asOf`; claims
  whose every evidence revision is in that set (`claimsIn`). Revisions without an authored time
  are left out and listed as a limitation.
- **C4 views**: context = scope plus one-hop current relations; container = component, API and
  event relations within two hops. Nodes exist only as edge endpoints, so every node has
  evidence. Labels go through `safe` plus URL/scheme stripping.
- **Citations**: the opaque handle is the span ID already returned by `queryEvidence`.

## Complexity Tracking

None.
