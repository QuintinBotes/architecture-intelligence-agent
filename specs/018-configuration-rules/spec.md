# Feature Specification: Configuration Rules in Decision Records

**Feature Branch**: `feat/092-config-rules`

**Created**: 2026-12-04

**Status**: Implemented · configuration facts from Proofmesh `b969a58` ([proofmesh#1061](https://github.com/QuintinBotes/proofmesh/issues/1061), fixed); per-file read status open as [proofmesh#1068](https://github.com/QuintinBotes/proofmesh/issues/1068)

**Milestone**: M4 · **Requirements**: R3 · **Issue**: #92

**Input**: Issue #92: "Check declared configuration rules (required package keys, shared-dependency settings) against code facts."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A configuration rule is checked per file (Priority: P1)

An architect's accepted decision record says every federated remote's `package.json` declares a key, and
that the host shares core dependencies as singletons, loaded eagerly. A reviewer asks whether the
baseline follows it and gets one gap row per file the rule names, each with citations, instead of an
abstention.

**Independent Test**: `tests/config-rules.test.ts` ingests a synthetic monorepo and one decision record,
then compares them with and without configuration facts.

**Acceptance Scenarios**:

1. **Given** a rule "Each `apps/*/package.json` declares `federation.name`" and a package that declares it, **When** compared, **Then** that package's row is `retained` and cites the key's line.
2. **Given** the same rule and a package read in full without the key, **When** compared, **Then** its row is `added-to-target` and cites the read of that file.
3. **Given** "`apps/host/module-federation.config.ts` shares `react-dom` with singleton and eager" and a config sharing it as a singleton only, **When** compared, **Then** the row is `changed` and names the setting not met.
4. **Given** a config that could not be read (for example a spread in `shared`), **When** compared, **Then** the row is `not-comparable` with an "Unknown" verdict, never satisfied.
5. **Given** a file with no configuration facts at all (see Dependencies), **When** compared, **Then** the row is `not-comparable`, never satisfied or violated.
6. **Given** a rule whose path matches no visible file, **When** compared, **Then** one `not-comparable` row says no visible file matches; hidden and absent look the same.

## Requirements *(mandatory)*

- **FR-001 Declared rules**: md2 reads, in `Decision`, `Decision outcome`, `Findings` and `Current state` sections:
  - "Each `<glob>/package.json` declares `<key>`", where the key has one or two dot-separated segments;
  - "`<path or glob>` shares `<package>` with `<setting>`[, `<setting>`][ and `<setting>`]", where a setting is `singleton`, `eager` or `import: false`.

  Backticks are optional. In a glob, `*` matches within one path segment and `**/` matches any number of segments. Each rule becomes a declared claim (`declares-key` or `shares`) on the entity `path:<glob>`; the settings are its `singleton`, `eager` and `import` attributes. Approval and target date come from the record, as for other statements. A sentence in any other form is counted as not interpreted, as before.
- **FR-002 Configuration facts**: a file is compared only from claims an extractor gives, which this feature defines as a contract:
  - `config-read` on `path:<file>` with `outcome: read` (read in full) or `outcome: unreadable` and a `reason`;
  - `declares-key` on `path:<file>`, object the key, evidence on the key's line;
  - `shares` on `path:<file>`, object the package, with the `singleton`, `eager` and `import` values as written, evidence on the entry's line.
- **FR-003 Gap rows**: for each rule, every file in the baseline snapshot whose path matches gets one row that cites the rule: `retained` (satisfied), `added-to-target` (read in full, key or package absent), `changed` (shared, but a named setting differs), or `not-comparable` (no `config-read`, or unreadable). Absence is concluded only from a file read in full.
- **FR-004**: The parser label stays `md2`: the change only adds sentence forms. Every sentence md2 read before is read the same way, and documents without these forms give byte-identical output (the golden packet).

## Dependencies

- Configuration facts come from Proofmesh (constitution VII). Since pin `b969a58` ([proofmesh#1061](https://github.com/QuintinBotes/proofmesh/issues/1061)) each package.json key (one and two segments) and each module-federation `shared` entry (JSON, and TS/JS literals) is a `defines_config` fact at its line, with `singleton`, `eager` and `import` as written. Ingest maps them to FR-002: `declares-key` and `shares` cite the fact's evidence, and `config-read` cites every fact of the file. A file Proofmesh read in part (`symbols: partial` from the build adapter, `framework: partial` from the TypeScript adapter, or a disposition detail) is `unreadable` with that as its reason.
- Open upstream ([proofmesh#1068](https://github.com/QuintinBotes/proofmesh/issues/1068)): Proofmesh gives no per-file configuration read status. So a file read in part for an unrelated reason is also `not-comparable`, the reason names only the capability, and a file with no configuration facts at all (a config without `shared`) has no `config-read` and stays `not-comparable` rather than `added-to-target`.

## Scope and non-goals

- In scope: the md2 sentence forms above, the claim contract, gap rows, and docs.
- Not in scope: reading configuration files here (no own extractor: constitution VII), keys of three or more segments, values of keys (only presence), other module-federation settings (`requiredVersion`, `strictVersion`, `shareScope`), conflicting rules for one file (each rule gets its own row), the ingestion worker's file path, options or ADR drafts for configuration rows.

## Success Criteria *(mandatory)*

- **SC-001**: The four scenarios (match, missing key, partial sharing, unreadable) give the rows above with citations.
- **SC-002**: The checkout golden packet is byte-identical.
