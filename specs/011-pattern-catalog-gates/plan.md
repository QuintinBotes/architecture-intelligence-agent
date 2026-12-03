# Implementation Plan: Extensible Pattern Catalog with Describe/Detect/Recommend Gates

**Branch**: `feat/011-pattern-catalog-gates` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #11

**Input**: Feature specification from `/specs/011-pattern-catalog-gates/spec.md`

## Summary

Move capability state out of code into a gate file (`catalog/gates.json`) separate from the
read-only vendored Unknot cards. Each pattern has independent describe/detect/recommend gates
(`disabled | experimental | enabled`). Promotion is a pure, tested check: capability fixtures of
all five kinds must pass, and `enabled` detect needs ≥90% precision on ≥20 held-out predictions.
A small detector framework runs over the authorized view's claims and entities; one starter
detector (publish-subscribe, from `publishes`/`consumes` claims) ships `experimental` with T08
fixtures. Custom packs load from `catalog/packs/<ns>/*.yaml`, validated against the vendored card
schema, describe-only. `archintel catalog report` prints a deterministic D/E/R coverage report
from the gate file.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping), as ADR-011.
**Primary Dependencies**: none new; vendored `vendor/unknot/yaml.mjs` for YAML.
**Storage**: JSON gate file and YAML pack directories in the repository.
**Testing**: `node:test` (`tests/catalog.test.ts`), T08 fixtures under `fixtures/patterns/`.
**Project Type**: CLI plus library.
**Constraints**: vendored cards read-only; M1 packet bytes unchanged; no forced match.
**Scale/Scope**: 266 vendored cards plus custom packs; one detector.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Catalog and report are local files; nothing upstream is written | Pass |
| II Evidence first | Every hypothesis lists evidence and counterevidence claim IDs; missing evidence → abstain, disabled → not supported, never "absent" | Pass |
| III Authorize first | Detectors take the authorized view (`claims`, `entities`) only; catalog cannot change facts or authorization | Pass |
| IV No egress | No model or network | Pass |
| V Deterministic | Sorted cards, stable report (no clock), gate file digest in report | Pass |
| VI Test first | `tests/catalog.test.ts` names T08 / FR ids; written before code | Pass |
| VII Reuse upstream | Unknot cards and schema reused as-is; schema gaps recorded as upstream feedback, not patched locally | Pass with note |
| VIII Simplicity | One detector, a ~40-line validator for the schema subset in use, no dependency | Pass |

## Project Structure

```text
catalog/gates.json                    # namespace defaults + per-pattern overrides (+ fixture dir)
src/catalog.ts                        # load vendored + packs, gates, validator, promotion check, report
src/detect.ts                         # detector framework + publish-subscribe detector
src/cli.ts                            # one `catalog report` block
fixtures/patterns/messaging.publish-subscribe/*.json   # T08 cases (claims + entities + expectation)
fixtures/patterns/packs/acme/*.yaml   # custom pack test cards (one valid, invalid ones)
tests/catalog.test.ts
```

## Design Notes

- **Gates**: `defaults[namespace]` then `patterns[id]` override; unknown namespaces default to
  describe `experimental`, detect/recommend `disabled` (packs start describe-only).
- **Promotion** (`promotionCheck`): any detect/recommend gate above `disabled` needs passing
  fixtures of kinds positive, misleading-negative, insufficient, hybrid, unseen-naming; `enabled`
  detect also needs ≥20 held-out match predictions at ≥90% precision. A test re-checks every
  non-disabled gate in `catalog/gates.json`, so a hand edit cannot bypass it.
- **Detection outcomes**: `not-supported` (gate disabled or no detector), `abstain` (no or
  partial structural evidence), `no-match` (interactions visible, none consistent),
  `match` (one hypothesis per scope; hybrid systems yield several). Names are never read.
- **Validator**: `type`, `const`, `enum`, `pattern`, `minLength`, `minItems`, `items`,
  `properties`, `required`, `additionalProperties: false`, local `$ref`, `if/then`. External
  `$ref`s (not vendored) accept any value and are listed as a limitation.

## Complexity Tracking

None.
