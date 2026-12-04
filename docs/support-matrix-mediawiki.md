# MediaWiki support matrix (connector `mediawiki-action-api/1`, converter `mw1`)

Feature 010 US2 (#24). Every row has a test named by its row ID in `tests/mediawiki.test.ts`. All rows
are verified **only against synthetic responses in MediaWiki Action API shape** (`formatversion=2`)
served by a local test server (`tests/mediawiki-server.ts`, fixture `fixtures/mediawiki/site.json`).
Live behavior is **blocked** on an approved test wiki, a read-only OAuth token for it and its source
owner's approval; the "Live" column stays `blocked` until then. Wiki extensions that change page
visibility (per-namespace or per-page read restrictions) are unsupported until tested.

| ID | Behavior | Handling | Live |
|---|---|---|---|
| MW-01 | Identity and sync | Instance `mediawiki:<site>` + page ID; revision = revision ID; section = md2 heading + occurrence over `mw1` text; scope `ns:<id>`. Allowlisted namespaces only, listed with `generator=allpages` and each page's head revision; continuation followed | blocked |
| MW-02 | Redirects | Redirect pages are never items: listed with `gapfilterredir=nonredirects`, and a returned redirect is skipped | blocked |
| MW-03 | Moves and deletes | A move keeps the page ID and adds a revision, so the incremental sync updates the same item (new title, new namespace scope); a move off the allowlist or a deleted page is hidden by reconcile, never tombstoned from absence | blocked |
| MW-04 | History, deleted and suppressed revisions | Incremental imports every revision since the watermark (`prop=revisions&pageids=…&rvend=…`, `rvcontinue` followed, 20 pages per page per sync, then `partial`); revisions flagged `texthidden` or `suppressed` are skipped and never read (`forbidden`) | blocked |
| MW-05 | Continuation | Only `gapcontinue`/`continue` keys are accepted, when returned and again when a stored cursor is used; the request URL is fixed (`api.php`, `action=query`) and never taken from a response | blocked |
| MW-06 | Errors (MediaWiki sends most with status 200) | `maxlag`/`ratelimited` and HTTP 429 are `rate-limited` (Retry-After honored); `readapidenied`, permission and OAuth errors are `forbidden`, never retried; `badrevids` is `not-found`; a non-wikitext content model (CSS, JavaScript, JSON, Lua) is `unsupported`; other errors `malformed` | blocked |
| MW-07 | Configuration and transport | `--connectors` kind `mediawiki` (`site`, `baseUrl` = the `api.php` URL, `namespaces`, `tokenEnv`); the read-only token comes from the named environment variable. GET only, one host, no redirects followed, 30 s / 4 MiB per call, plain HTTP only for `.test` hosts | blocked |
| MW-08 | Wikitext (`mw1`) | `=` headings → `#` lines; paragraph lines joined; `*`/`#` items → `- ` lines; links → their text; bold/italic marks dropped; templates and parser functions, extension tags (`ref`, `syntaxhighlight`, …), files, external links without text and tables → `[unresolved …]` labels, content dropped, never expanded; categories and comments dropped; body text never becomes a heading. Frontmatter: `title`, `representation: wikitext`, `converter: mw1`, `source-digest`, `unresolved` | blocked |
| MW-09 | Historical revision access | `MediaWikiAuthority` reads each revision as the end user (`revids=…&rvprop=ids\|content&rvslots=main`): deleted or suppressed text, a missing revision or another namespace is `deny`, even when the current page is public | blocked |
| MW-10 | Fail closed | No read right (`readapidenied`) is `deny`; an outage or a missing user token is `unknown`; each request reads every revision as the user, again in the recheck before output, and never reuses an earlier request's grant (#43); purpose policy can deny | blocked |
