# Deletion or access incident

**Trigger:** suspected disclosure, a deletion or erasure request, a revoked grant still served, or a canary found in a store, log or output.

**Principle:** quarantine first; follow `docs/security-and-privacy.md` (Incident and approval boundary). The security and data owners sign reopening; this runbook does not.

1. **Stop serving the affected tenant.** Pilot: `docker compose stop review worker`. This is the only immediate kill switch: there is no per-scope freeze.
2. **Preserve minimal evidence.** Audit events hold handles, gate results and error classes only. Export the window without private text:
   ```sql
   SELECT id, request_id, at, operation, principal, item, purpose, gate, error_class, epoch FROM audit_event
   WHERE at BETWEEN $1 AND $2 ORDER BY seq;
   ```
   Handles are HMACs under `ARCHINTEL_AUDIT_KEY`; re-derive a suspect's handle with the same key to match rows. Do not copy evidence bodies into tickets.
3. **Hide now.** If the source has deleted the item, sync it: `node src/cli.ts worker run --ledger "$LEDGER" --scope <scope> --phase reconcile --tombstones <log>` hides it at once and appends a tombstone to the log. Then `node src/cli.ts purge --ledger <dir|purge-role-url> --tenant <id> --tombstones <log>` removes everything derived from it, clears export staging and verifies by inventory. For an erasure request the source has not acted on yet, set the purge marker by hand so no query returns it (title is cleared; spans and snapshots drop it):
   ```sh
   LEDGER=<dir|postgres-url> node -e "const { openLedger } = await import('./src/ledger/port.ts'); const l = await openLedger(process.env.LEDGER); await l.markPurged(process.argv[1], process.argv[2], new Date().toISOString()); await l.close()" <tenant> <revision-id>
   ```
   A hand-set marker writes no tombstone. Record every revision hidden this way in the incident log: a restore must re-apply it (see [backup-restore.md](backup-restore.md)).
4. **Scope outputs and recipients.** Local packets are uncontrolled after download (`manifest.json` notice); list who received affected packets from the audit `review` events.
5. **Rotate.** Rotate `ARCHINTEL_AUDIT_KEY` only with the security owner (it unlinks handles across the change). Rotate database role passwords if a credential leaked.
6. **Verify before reopening.** Run the negative suite on a scratch database: `npm test` (noninterference, revocation, canary tests). Reopen only with dual approval from security and the data owner.

**Owner:** incident commander, security and data owner.
