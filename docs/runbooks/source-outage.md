# Source outage or revoked credential

**Trigger:** failures by adapter and error class rise, reconciliation age is over 24 h, or a source owner reports a revoked credential.

**Principle:** deny what cannot be verified now; keep other authorized sources usable. Never grant from a stale cache.

1. **Confirm scope.** List error classes for the affected period from the audit trail (PostgreSQL, as an operator with read access to `audit_event`):
   ```sql
   SELECT operation, gate, error_class, count(*) FROM audit_event
   WHERE at > now() - interval '1 hour' GROUP BY 1, 2, 3 ORDER BY 4 DESC;
   ```
   The query path already fails closed: the policy broker (`src/policy/broker.ts`) treats unknown, errors and outages as deny, so affected items drop out of every answer without naming them.
2. **Pause imports for the source.** Stop the worker step for that source: `docker compose stop worker` in the pilot, or disable its scheduled job. There is no per-scope pause flag: pausing means not running `worker run` for that source's scopes. The GitHub, Confluence and MediaWiki connectors are built but tested only against recorded responses. Live use waits on grants (#7, #8).
3. **Keep answering from other sources.** Do not stop `review`/`query`. Check that an unaffected principal still gets a packet:
   ```sh
   node src/cli.ts review --ledger "$LEDGER" --authority "$AUTHORITY" --principal reviewer --out /data/check
   ```
4. **Mark coverage partial.** A failed or truncated `worker run` publishes the scope's coverage as `partial` with the reason, and packets carry per-revision coverage. Record the outage in the incident log.
5. **Re-enable** only after the source owner confirms the new credential, a delegated allow/deny check passes for one allowed and one denied principal, and a full reconcile completes: `node src/cli.ts worker run --ledger "$LEDGER" --scope <scope> --phase reconcile --connectors <file>`.

**Owner:** connector maintainer with the source owner. **Escalate** to IAM/security if denial anomalies appear across tenants.
