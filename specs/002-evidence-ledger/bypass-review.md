# Direct-access bypass review: evidence ledger (feature 002)

**Date**: 2026-12-03 · **Scope**: `src/ledger/` at the merge commit of issue #2 · **Evidence**: `tests/ledger.test.ts`

The question: can the query or worker path read or change another tenant's evidence, or change stored evidence, by going around the application filters?

| Path | Local mode (`node:sqlite`) | Server mode (PostgreSQL) | Test |
|---|---|---|---|
| Omit the tenant filter in a query | A request opens only `<data>/<tenant>.db`, so no other tenant's rows are reachable | `FORCE ROW LEVEL SECURITY`; with no `app.tenant` set the policy matches nothing | "bypass attempts…": zero rows |
| Set another tenant's context | Tenant comes from the verified principal (`review` derives it from the principal, not a flag) | Same; even when set, rows of the original tenant are invisible | "bypass attempts…" |
| Write into another tenant | Separate file | Policy `WITH CHECK` rejects the insert | "bypass attempts…" |
| Path traversal via tenant name | `TENANT_RE` (`^[a-z0-9][a-z0-9-]{0,62}$`) rejects `../t1`, `a/b`, empty, uppercase | Same check before any query | "tenants with colliding native IDs…" |
| Change or delete stored evidence | `BEFORE UPDATE OF <immutable cols>` and `BEFORE DELETE` triggers abort | App role has `SELECT, INSERT` plus column-level `UPDATE` on mutable markers only; no `DELETE` | "stored revisions, spans and claims cannot be changed or deleted" |
| Escalate privileges | n/a (file permissions `0700` directory) | App role is not superuser, has no `BYPASSRLS`, cannot `SET ROLE postgres` or `ALTER TABLE … DISABLE ROW LEVEL SECURITY` | "bypass attempts…" |
| Ungrounded or dangling records | `validateCorpus` rejects before writing | Same | "ungrounded claims and dangling references are refused" |

**Residual items** (owned by later features):
- Row isolation is defense in depth. Source authorization still happens in the broker on every request (feature 005, #5).
- Purge needs a deletion path that the app role does not have. Feature 004 (#4) adds a separate purge role and leaves the app role without `DELETE`.
- The migration role (`migrate --admin-url`) owns the tables and is used only during release, never by the query or worker path (`docs/operations.md`).
