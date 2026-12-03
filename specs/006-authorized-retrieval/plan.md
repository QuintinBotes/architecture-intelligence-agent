# Implementation Plan: Authorized Lexical Retrieval and Bounded Edge Queries

**Branch**: `006-authorized-retrieval` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #6

## Summary

Add `queryEvidence` and generalize today's `impact()` (`src/analysis.ts`) into `impactPaths`. The
key design choice: **score in process over the authorized candidate set only**. Database full-text
indexes (SQLite FTS5 `bm25`, PostgreSQL `ts_rank` with corpus statistics) compute term statistics
over all rows, so hidden documents would shift ranking (T13). Instead, candidates are preselected
inside the tenant partition by token match plus the current ACL projection, authorized through the
broker, then BM25 is computed with document frequencies from that authorized set alone.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new.
**Storage**: `span_token(tenant, span_id, token)` inverted index for preselection (no statistics read from it beyond membership).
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
├── tokenize.ts     # deterministic lowercase/word split, shared by index and query
├── lexical.ts      # preselect (tenant + tokens + ACL projection) → broker authorize → BM25 on authorized set → top ≤12
└── edges.ts        # impactPaths: authorize edge, both endpoints and premises before expansion; ≤2 hops; cycle guard
src/analysis.ts     # impact() delegates to edges.ts
tests/retrieval.noninterference.test.ts   # T13
tests/retrieval.paths.test.ts             # T04
tests/retrieval.baseline.test.ts          # records recall@10, MRR, latency (T10 baseline)
```

**Structure Decision**: New `retrieval/` module; analysis keeps workflow logic.

## Design Notes

- **Preselection leak check**: candidate cap is applied after authorization, so the number of hidden matches cannot change which visible items make the cut.
- **Truncation flags** are computed from the authorized result only.
- **Timing**: report cold/warm latency distributions for present vs absent; no claim of elimination.

## Complexity Tracking

None.
