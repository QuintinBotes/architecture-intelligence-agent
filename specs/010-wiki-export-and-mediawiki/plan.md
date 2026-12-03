# Implementation Plan: Governed Wiki Export Adapter (Native MediaWiki deferred)

**Branch**: `feat/010-wiki-export` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #10

## Summary

US1 only. Add a governed audience to the Markdown wiki export and harden its reader
(`src/sources/wiki-export.ts`). The audience is decided by the existing authority/broker path, not
filtered in the reader: ingestion stores it with the page, `sourceRef` puts it on the `SourceRef`,
and `FixtureAuthority` denies a principal outside it. US2 (native MediaWiki, FR-003, SC-002) is
**deferred** to M6: the spec gates it on demand shown by M5 results; a new M6 issue tracks it.

**Format.** `archintel-wiki-export/1` stays readable unchanged. It is the synthetic-fixture form:
it has no audience and the fixture authority's grants simulate the source ACL
(`docs/ingestion-spec.md`: "Fixture ACLs simulate a source"). `archintel-wiki-export/2` adds:

```json
"audience": {"groups": ["arch"], "approvedBy": "admin-1@x.test", "approvedAt": "2026-11-30T00:00:00Z"},
"spaces": {"OPS": {"audience": {"groups": ["ops"], "approvedBy": "…", "approvedAt": "…"}}}
```

A page's audience is its space's audience, else the export's. A homogeneous audience is one set of
groups: every member sees every page it covers. A format-2 page with neither is **ungoverned**:
ingested, recorded as a limitation, and denied to everyone for every purpose.

**How audience and grants combine: both must allow.** The authority's grant for
`(instance, scope)` is checked first, as today; then, for a format-2 page, the principal must be in
one of the audience groups. The audience can only narrow what grants allow, so revoking a grant
still takes effect on the next check. Format 1 has no audience, so grants alone decide (M1 bytes
unchanged).

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18.
**Primary Dependencies**: none new.
**Storage**: no schema change. The audience is persisted as a second item parent
`audience:["g1","g2"]` (`[]` when ungoverned). `parents` is already a stored JSON column, so the
audience survives the ledger round trip (tested). `sourceRef` reads it from `parents[1…]` only, so a
manifest's own `parent` value cannot spoof it.
**Testing**: `node:test`, `tests/wiki-export.test.ts`; two-audience fixture `fixtures/wiki-audience/`.
**Constraints**: page text ≤1 MiB (Principle VIII); larger versions are flagged, never truncated.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Reader opens files read-only with `O_NOFOLLOW`; nothing written upstream | Pass |
| II Evidence first | Pages cited by instance, page, version, heading occurrence and digest | Pass |
| III Authorize first | Audience enforced in the authority behind the broker; ungoverned = deny every purpose; refusals never name pages | Pass |
| IV No egress | n/a | Pass |
| V Deterministic | Audience groups sorted and de-duplicated; M1 packet bytes unchanged (diffed) | Pass |
| VI Test first | SC-001, ungoverned and refusal tests written first and failing | Pass |
| VII Reuse upstream | n/a | Pass |
| VIII Simplicity | No schema migration; native MediaWiki named as deferred, not half-built | Pass |

## Project Structure

```text
src/sources/wiki-export.ts      # formats 1 and 2; audience; path, symlink, duplicate, size, UTF-8 checks
src/ingest.ts                   # audience as a second item parent; oversize and ungoverned limitations
src/authz.ts                    # SourceRef.audience; FixtureAuthority: grant AND audience
fixtures/wiki-audience/         # two-audience format-2 export (spaces ARC → arch, OPS → ops)
tests/wiki-export.test.ts       # SC-001, ungoverned, both-must-allow, ledger round trip, refusals, oversize
```

## Design Notes

- **Reader refusals** (all `PublicError`, none names a page, space or file):
  `SOURCE_FORMAT` unknown or missing format, malformed manifest or audience, format 1 declaring an
  audience (it would be silently ignored and widen access); `SOURCE_PATH` path escape, symbolic
  link anywhere below the export root (resolved path ≠ lexical path, plus `O_NOFOLLOW`), missing
  file, non-regular file; `SOURCE_DUPLICATE` repeated page ID or page version; `SOURCE_ENCODING`
  a body that is not UTF-8.
- **Oversize** (>1 MiB): the reader returns `bytes: null` without reading; ingestion records a
  count-only limitation and creates no revision. Older versions stay as history; an oversize
  current version leaves the page with no current revision (lookup is `NOT_FOUND`) rather than
  serving a stale one as current.
- **Limitations** name the export instance and counts only, never a page.

## Known Limits

- Ledger items are immutable, so an audience is fixed by the first ingest of a page. Narrowing it
  takes effect through the live grants (both must allow); re-scoping in the ledger needs feature 004
  purge or a new instance. Same as today's rule that a move needs a fresh permission decision.
- A plain export never proves live permissions; the audience is an administrator's assertion.
- `approvedBy` / `approvedAt` are validated but not persisted; provenance lives in the export.

## Deferred

- **US2 Native MediaWiki** (FR-003, SC-002: site + page ID + revision ID, redirects, moves,
  suppressed revisions): M6, gated on M5 demand. New issue to be created; not started here.

## Complexity Tracking

None.
