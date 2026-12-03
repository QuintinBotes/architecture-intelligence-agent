# Deletion or access incident

**Trigger:** suspected disclosure, a deletion or erasure request, a revoked grant still served, or a canary found in a store, log or output.

**Principle:** quarantine first; follow `docs/security-and-privacy.md` (Incident and approval boundary). The security and data owners sign reopening; this runbook does not.

1. **Stop serving the affected tenant.** Pilot: `docker compose stop review worker`. This is the only immediate kill switch today; per-scope freeze arrives with features 004 and 015.
2. **Preserve minimal evidence.** Audit events hold handles, gate results and error classes only. Export the window without private text:
   ```sql
   SELECT id, request_id, at, operation, principal, item, purpose, gate, error_class, epoch FROM audit_event
   WHERE at BETWEEN $1 AND $2 ORDER BY seq;
   ```
   Handles are HMACs under `ARCHINTEL_AUDIT_KEY`; re-derive a suspect's handle with the same key to match rows. Do not copy evidence bodies into tickets.
3. **Hide now.** For a deleted source revision, set the purge marker so no query returns it (title is cleared; spans and snapshots drop it):
   ```sh
   LEDGER=<dir|postgres-url> node -e "const { openLedger } = await import('./src/ledger/port.ts'); const l = await openLedger(process.env.LEDGER); await l.markPurged(process.argv[1], process.argv[2], new Date().toISOString()); await l.close()" <tenant> <revision-id>
   ```
   The full purge job through lineage, tombstone log and restore fence is feature 004 (not built). Until it exists, record every hidden revision in the incident log: it is the list a restore must replay (see [backup-restore.md](backup-restore.md)).
4. **Scope outputs and recipients.** Local packets are uncontrolled after download (`manifest.json` notice); list who received affected packets from the audit `review` events.
5. **Rotate.** Rotate `ARCHINTEL_AUDIT_KEY` only with the security owner (it unlinks handles across the change). Rotate database role passwords if a credential leaked.
6. **Verify before reopening.** Run the negative suite on a scratch database: `npm test` (noninterference, revocation, canary tests). Reopen only with dual approval from security and the data owner.

**Owner:** incident commander, security and data owner.
