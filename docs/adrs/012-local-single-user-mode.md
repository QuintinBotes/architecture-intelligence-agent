# ADR-012 | Local single-user mode for `archintel check`

**Status:** Accepted by the owner on 2026-12-09 (option 2) and built (#131). Amended by the owner on 2026-12-09 (#200): `--worktree` may check uncommitted changes, see Consequences. IAM and security review it before any shared or pilot use.

**Context and drivers:** Today `archintel check` needs a token, a JWKS and an authority file, because the service is multi-tenant (ADR-006, constitution III). That is right for a shared deployment, but it stops anyone from trying the checker on their own repository. Since #125, decision records can live in the repository, so one person's checkout holds everything a check needs. The person running it can already read every file in it. The constraint: authorization must not get a second code path, and nothing may leave the broker unauthorized.

**Alternatives:**
1. *Keep as is.* Document how to write an authority file and use the fixture-only `--principal`. No policy change, but `--principal` is labelled demo-and-tests-only, and recommending it for real use blurs that line.
2. *A built-in local authority.* `archintel check --repo <dir> [--adr-dir docs/adr]` builds an in-memory authority:
   - one principal, `local`, granted read, cite and export on one instance, `local/<repo>`, which is the checkout at its `HEAD` commit;
   - no token and no network: no connector configuration is accepted, and Proofmesh runs as today with its no-execution guarantee;
   - the ledger lives in a fresh temporary directory, deleted afterwards;
   - never served over HTTP or MCP.

   The run goes through the same `authorized()` path and the same audit event as any other.
3. *Skip authorization locally.* Rejected: a second, unauthorized code path is exactly what constitution III forbids, and it would drift.

**Decision and rationale:** Option 2. The authority is real in its own terms: the source is a directory the invoking OS user has just read, and a grant covers only what was read. All policy code stays the same, so noninterference holds by construction. Option 1 remains the documented path for shared ledgers.

**Consequences:**
- Results are true for one person's working copy at one commit. They must not be written to a shared ledger: local mode refuses `--ledger`, a PostgreSQL URL and `--tombstones`.
- By default uncommitted changes are not checked. Only the commit is, so the evidence is pinned. A dirty tree, new untracked files included, is reported as a limitation, never silently included.
- Amendment (#200): with `--worktree`, the working tree is checked as a commit archintel makes on HEAD. It is made through a copy of the index (`git add -A`, `write-tree`, `commit-tree`), so untracked files count and ignored ones do not, including those in the user's own ignore file (`core.excludesFile` or git's XDG default; only that path is read from their configuration). Hooks and fsmonitor stay off; a clean filter the repository's own `.git/config` defines runs, as on any `git add`. No ref, the index and no checkout file change. Its objects join the object store unreferenced, as with `git stash create`, until git gc prunes them. The evidence stays pinned, to that commit's blobs. The run says so on stderr and in its limitations, and the SARIF label is `<repo>@<HEAD>+worktree`, so it cannot pass for a check of a commit. This is for a coding agent checking its edit before it commits.
- Amendment (#205): with `--proofmesh-data <dir>`, Proofmesh indexes into a directory the caller owns, and archintel never deletes it. A second run on the same checkout then indexes only what changed. A directory that registers the same repository name at another path is refused. The ledger stays temporary, and nothing else is kept.
- SARIF output names `local/<repo>` and the commit, so a result uploaded from a laptop cannot pass for a governed run.

**Verification and revisit:** Tests that local mode:
- refuses `--ledger`, connector configuration, `serve` and `mcp`;
- uses the same `authorized()` path as a fixture principal (same rows on the checkout fixture);
- writes no file outside its temporary directory and `--out`;
- reports a dirty tree;
- with `--worktree`, checks an untracked file, leaves an ignored one out, labels the run, and changes no ref, index or file (`tests/worktree.test.ts`).

Revisit if anyone asks to share local results. That is the multi-user case again, and it needs ADR-006 in full.
