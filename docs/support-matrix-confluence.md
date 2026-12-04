# Confluence Cloud support matrix (connector `confluence-cloud-v2/1`, converter `cfs1`)

Feature 008 (#8, FR-006). Every row has a test named by its row ID in `tests/confluence.storage.test.ts`
(converter rows) or `tests/confluence.test.ts` (connector rows). All rows are verified **only against
synthetic responses in Confluence Cloud REST v2 shape** served by a local test server
(`tests/confluence-server.ts`, fixtures in `fixtures/confluence/`). Live behavior is **blocked** on a
read-only `read:page:confluence` grant for an approved test space, source-owner approval and the M3
IAM gate; the "Live" column stays `blocked` until then. Data Center is a separate adapter and not covered.

## Body representations

| ID | Input | Handling | Live |
|---|---|---|---|
| CF-01 | `storage` (XHTML) via `GET /wiki/api/v2/pages/{id}?body-format=storage&version=N` | Supported: converted to canonical Markdown-like text, then read by md2 | blocked |
| CF-02 | Any other representation (`atlas_doc_format`, `view`, `export_view`, missing body) | Refused as `malformed`; the version is quarantined, never guessed | blocked |

## Storage-format elements (converter `cfs1`)

| ID | Element | Canonical text | Live |
|---|---|---|---|
| CF-03 | `h1`–`h6` | `#`…`######` lines; repeated headings get occurrence numbers (md2), so selectors are heading + occurrence + lines | blocked |
| CF-04 | `p`, `div`, `blockquote`, `pre`, `section` | One line per block, whitespace collapsed, blocks separated by a blank line | blocked |
| CF-05 | `ul`, `ol`, `li` (nested) | One `- ` line per item | blocked |
| CF-06 | `table`, `tr`, `th`, `td` | One line per row, cells joined by ` \| `; block content inside a cell starts a new line | blocked |
| CF-07 | Inline markup (`strong`, `em`, `code`, `a`, `span`, …) | Text kept, markup dropped | blocked |
| CF-08 | `br` | Starts a new line | blocked |
| CF-09 | Entities: XML five, `nbsp`, common typographic names, numeric | Decoded; other named entities left literal | blocked |
| CF-10 | CDATA sections | Text kept | blocked |
| CF-11 | XML comments | Dropped | blocked |
| CF-12 | Body text that starts with `#` | Escaped as `\#`: body text never becomes a heading | blocked |
| CF-13 | `ac:link` | Its link body text; with no body text, `[unresolved link]`. Targets are not followed | blocked |
| CF-14 | Macros (`ac:structured-macro`, `ac:macro`) of any name, including rich-text bodies (info, panel, expand, code, include, excerpt, jira, children) | `[unresolved macro: <name>]`; content dropped, never executed or interpreted | blocked |
| CF-15 | Other `ac:` elements (`ac:image`, `ac:emoticon`, `ac:task-list`, `ac:placeholder`, …) | `[unresolved ac:<name>]`; content dropped | blocked |
| CF-16 | `ac:layout`, `ac:layout-section`, `ac:layout-cell` | Transparent: their content converts normally | blocked |
| CF-17 | Embeds (`img`, `iframe`, `object`, `embed`, `script`, `style`) | `[unresolved embed: <name>]`; content dropped | blocked |
| CF-18 | `ri:` resource identifiers | Ignored (no text) | blocked |
| CF-19 | Frontmatter | `title` (from the API), `representation`, `converter`, `source-digest` (SHA-256 of the storage body), `unresolved` count. The revision digest is over the canonical text | blocked |
| CF-20 | Determinism | Same body and title give identical bytes | blocked |

A macro label inside a Decision, Findings or Current state section counts as an uninterpreted
sentence, so that revision's coverage is `partial`.

## Pages, versions and sync

| ID | Behavior | Handling | Live |
|---|---|---|---|
| CF-21 | Page statuses | `current` imported; `trashed` is an authoritative delete; `archived`, `draft` and pages that vanish are hidden by reconcile pending confirmation, never deleted | blocked |
| CF-22 | Version history | Backfill imports the head; incremental imports every version created since the watermark from `/pages/{id}/versions` | blocked |
| CF-23 | Moves | A move creates no version, so reconcile finds it; the item's scope moves to the new space, so every later decision is asked of the new space and old space ACLs are never reused | blocked |
| CF-24 | Comments, attachments, children, labels, properties | Never requested | blocked |
| CF-25 | Cursor links | Only returned `_links.next` is followed, after checking origin and path (same allowlisted space listing); stored cursors are re-checked; cursors are never synthesized | blocked |

## Limits

| ID | Limit | Value | Live |
|---|---|---|---|
| CF-26 | Canonical text per version | 1 MiB; over it the version is quarantined `oversize`, never truncated | blocked |
| CF-27 | Version walk per page per sync | 20 version-list pages; beyond it coverage is `partial` | blocked |
| CF-28 | Listing page size | 25 by default, at most 250 | blocked |
| CF-29 | Per-call timeout / response size | 30 s / 4 MiB; redirects are never followed; plain HTTP only for `.test` hosts | blocked |
| CF-30 | Rate limits | 429 (and 503 with Retry-After) retried by the worker, ≤5 attempts, Retry-After as a floor; 401/403 never retried; other 5xx retried as transient | blocked |
