# Backup and restore

**Targets:** RPO ≤24 h (nightly backup) and RTO ≤4 h. These are drill targets, not guarantees. Restore quarterly and before the first live pilot (SC-001), always into an isolated location first.

## Backup

Local ledger (one `node:sqlite` file per tenant; `VACUUM INTO` gives a consistent copy of a live database):

```sh
node scripts/backup.ts backup-local <ledger-dir> <backup-dir>
```

PostgreSQL (custom-format `pg_dump` from the pinned `postgres:16-alpine` image through Docker, so the client matches the server's major version; the password travels in `PGPASSWORD`, not argv):

```sh
node scripts/backup.ts backup-pg postgres://archintel_owner:…@db/archintel ledger-$(date -u +%F).dump
```

Back up as the owning role. Encrypt the file at rest and keep 30 days (`docs/security-and-privacy.md`). Keep the deletion incident log (see [deletion-access-incident.md](deletion-access-incident.md)) separately from the backups.

## Restore

1. **Restore into isolation.** A new directory or a new, empty database that no query or worker points at:
   ```sh
   node scripts/backup.ts restore-local <backup-dir> <new-ledger-dir>       # refuses a non-empty directory
   createdb archintel_restore && node scripts/backup.ts restore-pg ledger.dump postgres://…/archintel_restore
   ```
2. **Check schema and version.** `SELECT value FROM archintel_meta WHERE key = 'schema_version'` (local: table `meta`) must equal `SCHEMA_VERSION` in `src/ledger/schema.ts`; a newer version is refused with `LEDGER_VERSION`. If the release moved forward since the backup, run `node src/cli.ts migrate --admin-url …` (migrations are additive).
3. **Replay deletions and revocations made after the backup.** Keep the tombstone log separate from the backups and never restore it over a newer copy. While the restored ledger lags that log, `review` and `query` run with `--tombstones <log>` and serve nothing. Then run:
   ```sh
   node src/cli.ts restore --ledger <restored> --tenant <id> --tombstones <log> --backup <id> --scopes <git-a,wiki-a> [--connectors <file>]
   ```
   It fences the copy, replays the log and purges, and reconciles each scope through the connector `worker run` uses (pass the same `--connectors` file for GitHub, Confluence or MediaWiki scopes). It opens the copy only when the purge inventory is clean and every reconcile listed its scope completely. Otherwise it exits 1 and the copy stays fenced. See [operations.md](../operations.md#runbooks). The log holds only authoritative source deletes. Revisions hidden by hand with `markPurged` ([deletion-access-incident.md](deletion-access-incident.md) step 3) are not in it: re-apply each one from the incident log before reopening.
4. **Revalidate.** Row-level security must be forced on every table: `SELECT relname FROM pg_class WHERE relkind = 'r' AND relrowsecurity AND NOT relforcerowsecurity` returns nothing. Then check one allowed and one denied principal against the restored ledger, as the application role:
   ```sh
   node src/cli.ts review --ledger <restored> --authority <authority.json> --principal reviewer --out /tmp/restore-check   # writes a packet
   node src/cli.ts review --ledger <restored> --authority <authority.json> --principal guest --out /tmp/restore-guest      # POLICY_BLOCK, writes nothing
   ```
   Do not run `npm test` against a restored ledger: the suite writes its own tenants. The release candidate's T07/T12/T13 suites (`tests/purge.*.test.ts`) run in CI on scratch databases, and `node src/cli.ts eval run` grades the gold corpus.
5. **Reopen.** Point the query and worker steps at the restored ledger. The platform lead records the restore in the release log.

## Drill

```sh
node scripts/backup.ts drill --pg postgres://postgres:…@localhost:55432/postgres   # writes build/restore-drill.json
```

The drill ingests the synthetic fixture, backs it up, restores into a fresh directory and a fresh database on the same server, then checks schema version, corpus, run and audit equality and forced row-level security, and drops the drill databases. `tests/ops.backup.test.ts` runs the same drill in CI. Times in the report are from the machine that ran it, not production.
