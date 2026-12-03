# Feature Specification: Read-Only Confluence Cloud Connector

**Feature Branch**: `008-confluence-cloud-connector`

**Created**: 2026-12-03

**Status**: Draft · **Blocked** on a read-only Confluence Cloud grant (`read:page:confluence`) for an approved test space, source-owner approval and the M3 IAM gate.

**Milestone**: M3 · **Requirements**: R1, R3, R7 · **Eval cases**: T01, T03, T07, T09, T12

**Input**: User description: "Import allowlisted Confluence Cloud spaces read-only with page versions, inherited restrictions, cursor pagination, incremental sync and deletes."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Versioned page import (Priority: P1)

A source owner allowlists one space; the connector imports pages with page ID, parent, version,
body and heading offsets, and citations resolve to page + version + heading + digest.

**Why this priority**: Decisions and targets live in wiki pages.

**Independent Test**: Backfill the test space, edit a page, sync, and cite both versions.

**Acceptance Scenarios**:

1. **Given** an allowlisted space, **When** backfill runs, **Then** every page is imported or marked unsupported, following returned cursors only.
2. **Given** a page edited, **When** synced, **Then** the new version is stored and the old one stays citable only where retrievable and authorized.
3. **Given** a page moved to another space, **When** synced, **Then** a fresh permission decision is made; old parent ACLs are not copied.

### User Story 2 - Inherited restrictions (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a nested page restricted under its parent, **When** an unauthorized user queries, **Then** nothing from it appears, verified by actual delegated reads.
2. **Given** a group removed from a space, **When** the user queries next, **Then** content from that space is gone.
3. **Given** a page deleted, **When** synced, **Then** it is unservable at once and purged.

### Edge Cases

- Comments and attachments disabled until independently versioned and authorized.
- Macros and embeds are unresolved and labeled.
- Cursor host or path not matching the allowlist: refused.
- Data Center is a separate adapter and not covered here.

## Requirements *(mandatory)*

- **FR-001**: The connector MUST request only scopes needed for page and version reads, starting with `read:page:confluence`.
- **FR-002**: It MUST follow returned cursor links after validating host and path; it MUST NOT synthesize cursors.
- **FR-003**: Page identity MUST be site + page ID; revisions are page versions.
- **FR-004**: Access MUST be checked through delegated reads per user, including page and space restrictions.
- **FR-005**: Rate limiting MUST honor Retry-After with bounded retries.
- **FR-006**: A support matrix MUST document supported body representations, macros and limits.

## Success Criteria *(mandatory)*

- **SC-001**: Pinned replay, inherited restriction, removal during query, edit/move/delete and missed-change recovery demonstrated on the test space.
- **SC-002**: Zero write operations in the source operation log.

## Assumptions

- Development uses recorded synthetic responses; the live requirement closes only on the approved tenancy.
