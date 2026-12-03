# Implementation Plan: Architecture Artifact Ingestion (ADR, OpenAPI, IaC, Manifests, Catalogs)

**Branch**: `feat/009-architecture-artifacts` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #9

**Input**: Feature specification from `/specs/009-architecture-artifacts/spec.md`

## Summary

Split the feature by who owns the bytes. Markdown decision records are this repository's (md1):
frontmatter `status`, `supersedes`, `superseded-by` and `supersedes-version` become declared
claims on a `decision:<id>` entity anchored to their frontmatter line, and only accepted,
non-superseded decisions form target snapshots; conflicting accepted decisions all stay.
Everything else (OpenAPI, deployment manifests, IaC, catalogs) is Proofmesh's: the importer takes
what Proofmesh extracts, records a manifest workload as declared deployment intent, and turns what
Proofmesh reports as not read (file dispositions, unresolved configuration references) into partial
coverage with a reason class. Where Proofmesh says nothing, an upstream issue and a known-gap watch
test stand in for the missing support; no local parser is written. Catalog ownership and APIs
(US1) are imported since proofmesh#903; since proofmesh#940 a catalog Component or API no reviewed
mapping names becomes one (SC-001).

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping), as ADR-011.
**Primary Dependencies**: none new; Proofmesh (subprocess, snapshot export) for code and IaC facts; vendored `vendor/unknot/yaml.mjs` for Markdown frontmatter only.
**Storage**: in-memory corpus (`src/model.ts`); no schema change.
**Testing**: `node:test` — `tests/artifacts.adr.test.ts` (no extractor), `tests/artifacts.ingest.test.ts` (real Proofmesh, pinned build), `tests/proofmesh-contract.test.ts` (#902, #903, #940 fixed), `tests/artifacts.catalog.test.ts` (SC-001).
**Project Type**: CLI plus library.
**Constraints**: M1 packet bytes unchanged; no YAML/OpenAPI/HCL/catalog parsing here; synthetic fixtures only.
**Scale/Scope**: fixture `fixtures/artifacts/` (repo A/B plus a generated >1 MiB file, wiki export of 9 ADR versions).

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Artifacts read as bytes at pinned commits; no template rendering, plan, fetch or codegen; Proofmesh runs `no_execution` | Pass |
| II Evidence first | Status and supersession claims cite their frontmatter line; deployment manifests are `declared`, never `observed`; superseded and conflicting decisions are kept, not resolved | Pass |
| III Authorize first | New claims and spans flow through the existing authorized view; no new output path | Pass |
| IV No egress | No model, no network | Pass |
| V Deterministic | Claim and span IDs derived; coverage sorted by path; M1 packet byte-identical (checked) | Pass with note: md1 gains frontmatter claims without a parser-version bump, because the version is in the M1 manifest whose bytes must not change |
| VI Test first | Tests written first and failed (ADR targets, intent attr, coverage field); watch tests named by upstream issue | Pass |
| VII Reuse upstream, fix upstream | No local OpenAPI/YAML/HCL/catalog extraction. Gaps filed: proofmesh#924 (templated manifests), #925 (malformed manifests), #926 (OpenAPI external `$ref`), #927 (namespace); existing #902, #903 | Pass |
| VIII Simplicity | ~40 lines across `adr.ts`, `ingest.ts`, `proofmesh.ts`; no new types beyond `PmCoverage` | Pass |

## Project Structure

```text
src/extract/adr.ts            # frontmatterLines: line of each frontmatter key
src/ingest.ts                 # decision-record claims, target eligibility, supersession pass, deployment intent, coverage limitations
src/extract/proofmesh.ts      # PmSnapshot.coverage from file dispositions and unresolved configuration assertions
fixtures/artifacts/repo/A,B   # OpenAPI with remote $ref, Terraform with remote module, Helm template, malformed and literal k8s manifests, vendored file
fixtures/artifacts/wiki/      # ADR lifecycle cases
tests/artifacts.adr.test.ts
tests/artifacts.ingest.test.ts
docs/support-matrix-artifacts.md
```

## Design Notes

- **Decision identity**: frontmatter `id` (e.g. `ADR-2`), else `<instance>/<pageId>`. Links name ids.
- **Target eligibility**: a page version with a Decision section forms a target snapshot only when
  `status: accepted` and it has no `superseded-by`. An *accepted* record's `supersedes` removes the
  superseded record's target snapshots; its `supersedes-version: N` removes version N of the same
  page. A proposed record's links are claims and change nothing. Decision statements of
  non-eligible versions stay as declared target-state claims carrying their `approval` label, so
  nothing is silently dropped; they just are not a comparable target.
- **Supersession scope**: the pass runs in `deriveTargetRules`, so the worker applies it within one
  batch only. Named as a shortcut in code.
- **Deployment intent**: a fact whose source is a Proofmesh `workload` symbol is `declared` with
  `attrs.intent = deployment` and a limitation naming proofmesh#927; env stays `source-only` until
  Proofmesh reports the namespace.
- **Coverage reason classes**: `oversize`, `vendored`, `malformed`, `excluded`, `unsupported` (file
  dispositions), `external-module`, `unresolved-reference` (unresolved configuration assertions).
  Each becomes an ingest limitation `path@commit: partial coverage (class: detail)` and marks the
  revision `partial`. The checkout fixture produces none, so M1 is unchanged.

## Complexity Tracking

None.
