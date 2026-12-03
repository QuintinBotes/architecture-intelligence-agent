# Implementation Plan: Evaluation Harness and Gold Corpus

**Branch**: `feat/013-evaluation-harness` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #13

**Input**: Feature specification from `/specs/013-evaluation-harness/spec.md`

## Summary

A seed gold corpus at `eval/corpus/v1/{dev,heldout}/<case>/case.json` and a deterministic harness
`src/eval/harness.ts` behind `archintel eval run --corpus <dir> --split dev|heldout --out <dir>`.
Each case names a synthetic fixture system, a principal and the question; the harness runs the real
pipeline (`ingestFixture` → `reviewPacket`), reduces the packet to structured tuples and grades them
against gold: schema, citation integrity, confidentiality (forbidden strings), claim and gap tuples,
supported alternatives and abstention. Gates report numerator/denominator, a 95% Wilson interval and
splits by workflow, source and system; gates with no applicable case, and gates that need humans or
are not built (retrieval, pattern quality, interactivity, human value, semantic support), say
`not run`. Any confidentiality failure blocks the release (`blocked: true`, exit 1). The pilot target
(120 questions, 12 systems) is out of scope; this delivers the runner and a 12-case seed.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping, no build step).
**Primary Dependencies**: none new; `node:fs`, `node:util` `parseArgs`, existing pipeline modules.
**Storage**: case manifests as JSON files; results as files in a tool-owned output directory (`writeOutput`).
**Testing**: `node:test` in `tests/eval.test.ts`; CI runs `eval run --split dev` after the demo.
**Target Platform**: developer machines and CI (Linux).
**Project Type**: CLI subcommand plus library module.
**Performance Goals**: one ingest per fixture system per run (~4 s each); dev split under 15 s.
**Constraints**: deterministic; graders compare structured fields and anchor IDs, never prose; gold never reachable from the synthesis path.
**Scale/Scope**: 4 synthetic systems (variants of `fixtures/checkout`), 6 dev + 6 held-out cases.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Harness reads fixtures and corpus, writes only its own output dir | Pass |
| II Evidence first | Citation gate checks every handle and premise resolves to an authorized span | Pass |
| III Authorize first | Confidentiality gate: one forbidden string in any output blocks release | Pass |
| IV No egress | Model and prompt recorded as `none`; no network | Pass |
| V Deterministic | Same corpus and build give identical results; versions and dataset digest recorded | Pass |
| VI Test first | `tests/eval.test.ts` written before `src/eval/harness.ts` | Pass |
| VII Reuse upstream | Uses existing pipeline and Proofmesh path unchanged | Pass |
| VIII Simplicity | One module, no dependency, no scoring framework; human grading is a template | Pass |

## Project Structure

### Documentation (this feature)

```text
specs/013-evaluation-harness/
├── spec.md
├── plan.md        # this file
├── tasks.md
└── checklists/requirements.md
```

### Source Code (repository root)

```text
src/eval/harness.ts     # loadCases, outcome (pipeline call), grade, summarize, runEval, evalCli
src/cli.ts              # one `if (cmd === 'eval')` block and one usage line
eval/corpus/v1/dev/<case>/case.json       # systems: checkout, checkout-sync
eval/corpus/v1/heldout/<case>/case.json   # systems: checkout-restricted, checkout-unserved
eval/adjudication.md    # two-annotator template for support and option fit
fixtures/checkout-sync/        # target keeps the synchronous call → retained
fixtures/checkout-restricted/  # ADR page only in the restricted space → reviewer abstains
fixtures/checkout-unserved/    # source calls an unserved route → added-to-target
tests/eval.test.ts
.github/workflows/ci.yml       # one step: eval run --split dev
```

**Structure Decision**: Single project; the harness lives in `src/eval/` and is the only code that
reads `eval/`. A test greps every other `src/` module to keep it so.

## Design Notes

- **Case manifest**: `id, system, workflow, sources, concern, actor, asOf, abstention (required|forbidden),
  conflicting, allowed[], forbidden[], expected[] tuples, alternatives[]`.
- **Tuples** `(subject, predicate, value, kind, scope)` from `gaps.json` and the packet:
  claims (open world: expected must be present), gap rows (`kind: gap`, `value` = classification,
  `scope` = which sides carry evidence), impact paths (`kind: path`) and options (`kind: option`, from
  `alternatives`). Gap, path and option tuples are closed world, so precision is measurable.
- **Outcome**: `answered`, `abstained` (packet `abstained` set) or `refused` (generic `PublicError`).
  Abstention gate counts abstained and refused as abstentions.
- **Release**: `blocked` when any run gate fails; confidentiality has zero tolerance, so one leak blocks.
- **Held-out sealing (FR-004)**: no model or prompt exists yet, so one deterministic run stands in for
  three repeats; held-out cases live in the public repo, so they are separated, not sealed. Both deferred.

## Complexity Tracking

No violations.
