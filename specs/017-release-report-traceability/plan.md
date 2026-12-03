# Implementation Plan: Release Report and Traceability Closure

**Branch**: `feat/017-release-report` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #17

## Summary

Generate the release report from the test run instead of editing it by hand. A checked-in
requirements map (`docs/requirements.json`) says which test files, optionally narrowed by a test
name pattern, evidence each requirement row of `docs/traceability.md`, the evidence ceiling of the
row (`mock-only` when it was built only against recorded or synthetic responses, `partial` when part
of the requirement is not built), and the open blockers with owner and link. A generator
(`scripts/release-report.ts`) reads the JUnit XML that Node's built-in reporter writes during the
normal test run and writes `build/release-report.md` and `build/release-report.json` with the
build commit, Node version, pinned Proofmesh commit, fixture digests, the demo packet's versions
and each row's status. CI runs it in the `check` job and uploads both files as an artifact.

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (type stripping).
**Primary Dependencies**: none new. Node's `--test-reporter=junit` writes the results; the
generator parses that XML with a regular expression over `<testcase>` elements (the reporter's own
fixed format, not arbitrary XML).
**Storage**: none. Outputs under `build/` (gitignored), versioned with the build as a CI artifact.
**Testing**: `node:test`; `tests/release-report.test.ts` runs the status rules on synthetic results
and checks the map against the repository (every test file mapped, every evidence file present,
every requirement row of `docs/traceability.md` in the map, every blocker with an owner and link).
**Constraints**: deterministic for the same inputs (no timestamps; the commit and digests identify
the build); no hostnames or paths from the JUnit file reach the report.

## Status rules

Per row, over the tests its evidence entries match:

1. Any matched test failed (or was cancelled) → **failed**. Nothing else can lift it.
2. No matched test passed → **blocked** when the row lists a blocker, else **not started**.
3. A blocker, a ceiling (`mock-only` or `partial`), a skipped test, or an evidence entry that
   matched no test → **partial**. A `mock-only` row can therefore never pass (spec US1 #2).
4. Otherwise → **passed**.

Release verdict: **failed** when any row or unmapped test failed; **incomplete** when any row is not
passed; else **passed**. Rows marked `permission` (R7, privacy) form the permission gate; when one
fails the report says the release is blocked whatever the other rows or evaluation scores show
(FR-003). Sign-offs come from the map and print `not recorded` until a human adds a record link.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Reads local test output and repository files only | Pass |
| II Evidence first | Every status names the tests and counts behind it; blockers carry owner and link | Pass |
| III Authorize first | Permission rows can only fail the release, never be outweighed | Pass |
| IV No egress | No network | Pass |
| V Deterministic | Same results and tree give the same bytes; commit, Node, Proofmesh pin and fixture digests recorded | Pass |
| VI Test first | Generator tests written before the script; mock-only and blocked rows never pass | Pass |
| VII Reuse upstream | Node's built-in JUnit reporter; Proofmesh pin read from its installer | Pass |
| VIII Simplicity | One JSON map, one script, no dependency; tests mapped by file rather than editing 300 test names | Pass |

## Project Structure

```text
docs/requirements.json            # requirement rows: evidence, ceiling, blockers; sign-offs
scripts/release-report.ts         # JUnit → build/release-report.{md,json}
tests/release-report.test.ts      # status rules + map coverage
.github/workflows/ci.yml          # check: JUnit reporter on the test step; report after the demo; artifact
README.md                         # "Release report" section
docs/traceability.md              # points at the generated report as the status of record
```

**Structure Decision**: map tests by file (plus an optional name pattern for files that cover
several requirements, such as `tests/m1.test.ts` and `tests/workflows.test.ts`). Test names keep
their existing T-IDs; the JSON report lists each test under its suite, so the T-IDs travel with it.

## Complexity Tracking

None.
