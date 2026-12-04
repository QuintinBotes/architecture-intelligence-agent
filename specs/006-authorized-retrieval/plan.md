# Implementation Plan: Authorized Lexical Retrieval and Bounded Edge Queries

**Branch**: `006-authorized-retrieval` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #6

## Summary

Add `queryEvidence` and generalize today's `impact()` (`src/analysis.ts`) into `impactPaths`. The
key design choice: **score in process over the authorized candidate set only**. Database full-text
indexes (SQLite FTS5 `bm25`, PostgreSQL `ts_rank` with corpus statistics) compute term statistics
over all rows, so hidden documents would shift ranking (T13). Instead, the tenant partition is
loaded from the ledger, projected through the broker (`authorizedView`, unknown excludes), and an
in-memory index is built from that authorized view per request; BM25 (k1 1.2, b 0.75) uses N,
document frequencies and average length from the authorized documents alone.

**Searchable text.** A span is searchable by what the authorized view holds about it: revision
title, selector heading, item path (`nativeId`), and every visible claim it supports rendered as
`subject-name predicate object-name`. Those statements are the snippet. Wiki section spans (#84)
also hold their section text with HTML comments blanked (`span.text`, schema version 2); it is
searchable, and its first 200 characters are the snippet when the span supports no claim.
Sections do not nest: each runs from its heading to the next heading of any level, and a heading
with no text below it gets no span (#90). A section span carries the revision title only when its
page has no statement spans, and a section hit is dropped when a matched statement span of the same
revision lies in its lines, so the precise statement is the hit (#90).
Tokens: camelCase split, lowercase, split on non-alphanumerics; no stemming or stopwords (this is
the baseline feature 013 compares against).

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new.
**Storage**: none new. An in-memory index built from the authorized view is enough at fixture and pilot scale (Principle VIII); a `span_token` preselection table is deferred until a tenant corpus is too large to load per request, and if added it must still take no statistics from unauthorized rows.
**Testing**: `node:test`; hidden-present vs absent comparison over IDs, ranking, counts, snippets, paths; denied-node and cycle fixtures; recall@10/MRR/latency baseline recorded to `build/eval/retrieval-baseline.json`.
**Constraints**: limit ≤12; maxHops ≤2; no embeddings/vector/graph store (ADR-004).

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | n/a | Pass |
| II Evidence first | Results are span handles with locators | Pass |
| III Authorize first | Score/count/traverse authorized view only; stats from authorized set | Pass |
| IV No egress | n/a | Pass |
| V Deterministic | Stable tie-break by span ID | Pass |
| VI Test first | T04/T13 fixtures first | Pass |
| VII Reuse upstream | Edge facts from Proofmesh-derived claims | Pass |
| VIII Simplicity | In-process BM25 over ≤ few thousand candidates; ADR-004 triggers before anything heavier | Pass |

## Project Structure

```text
src/retrieval/
├── lexical.ts      # tokenize; queryEvidence: authorized view → in-memory index → BM25 on authorized set → top ≤12
└── edges.ts        # impactPaths: edge claim, both endpoints, evidence and premises in the view before expansion; ≤2 hops; cycle guard
src/analysis.ts     # impact() delegates to edges.ts walkPaths (M1 packet bytes unchanged)
src/cli.ts          # archintel query --ledger --authority --principal --concern
tests/retrieval.noninterference.test.ts   # T13
tests/retrieval.paths.test.ts             # T04
tests/retrieval.baseline.test.ts          # records recall@10, MRR, latency (T10 baseline)
```

**Structure Decision**: New `retrieval/` module; analysis keeps workflow logic.

## Design Notes

- **Preselection leak check**: candidate cap is applied after authorization, so the number of hidden matches cannot change which visible items make the cut.
- **Truncation flags** are computed from the authorized result only.
- **Response envelope**: `schemaVersion`, `requestId` (injected, else a digest of asOf and the request), `asOf`, `coverage` (`unsupported` with no hits, `partial` if a hit's revision is partial), `partial` (truncated or partial coverage). Hits carry `spanHandle`, `locator`, `selector`, `kind` (source item kind), `scope` (`instance/scope`), `coverage`, `title`, `snippet`, `score`.
- **Denied ≡ nonexistent**: a hidden or unknown `snapshotId` or `entityId` leaves no documents or edges, so the response equals the nonexistent case.
- **Edges** are current claims with the requested predicates (default `consumes`, `interacts`, `dispatches_to`, `calls`); a path is labeled `inferred` when any of its edges is.
- **Timing**: report cold/warm latency distributions for present vs absent; no claim of elimination.

## Complexity Tracking

None.
