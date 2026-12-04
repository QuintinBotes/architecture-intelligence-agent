# Feature Specification: Governed Wiki Export Adapter and Native MediaWiki

**Feature Branch**: `010-wiki-export-and-mediawiki`

**Created**: 2026-12-03

**Status**: Draft · Export adapter exists for the fixture (M1). Native MediaWiki (#24, M6, built at the project owner's request) is **built against synthetic Action API responses** from a local server (`tests/mediawiki.test.ts`, `docs/support-matrix-mediawiki.md`); live use is **blocked** on an approved test wiki and its source owner's approval.

**Milestone**: M3 (export), M6 (native MediaWiki) · **Requirements**: R1, R7 · **Eval cases**: T01, T03, T07

**Input**: User description: "Support other wikis through a versioned export manifest with a governed audience, and later a native MediaWiki adapter with page and revision identity."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Governed export (Priority: P1)

An administrator provides a Markdown export with a manifest naming instance, pages, versions,
parents and the audience allowed to see it; the export is searchable only by that audience.

**Why this priority**: Lets teams on other wikis pilot without a live connector.

**Independent Test**: Import a two-audience export; query as members and non-members.

**Acceptance Scenarios**:

1. **Given** an export with a declared homogeneous audience, **When** a member queries, **Then** its pages are citable by page, version, heading and digest.
2. **Given** an export without a governed audience, **When** anyone queries, **Then** it is unavailable to shared search.
3. **Given** a manifest path that escapes the export directory or a wrong format version, **When** imported, **Then** the import is refused.

### User Story 2 - Native MediaWiki (Priority: P3)

**Acceptance Scenarios**:

1. **Given** a MediaWiki site, **When** synced, **Then** pages are identified by site + page ID + revision ID and section.
2. **Given** a suppressed or inaccessible old revision, **When** requested, **Then** it is denied even if the current page is public.
3. **Given** redirects and moves, **When** synced, **Then** identity follows page ID.

### Edge Cases

- Wiki extensions that change visibility are unsupported until tested.
- A plain export never proves live permissions.

## Requirements *(mandatory)*

- **FR-001**: The export format MUST be versioned (`archintel-wiki-export/1`) and validated, including path containment.
- **FR-002**: Exports MUST declare a governed audience or stay unavailable to shared search.
- **FR-003**: The native adapter MUST implement the connector port and check historical revision access separately.

## Success Criteria *(mandatory)*

- **SC-001**: Two-audience export fixture: zero disclosure to non-members.
- **SC-002**: Native adapter (when built): redirect, move and suppressed-revision fixtures pass.

## Assumptions

- Native MediaWiki was gated on M5 demand (implementation plan M6); the project owner lifted the gate for #24.
