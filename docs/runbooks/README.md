# Runbooks

Operational procedures for the tenant-private pilot (ADR-010, `docs/operations.md`). They use only commands that exist today. Where a capability is not built yet, the step says so and names the feature that will build it: do the manual step or stop, never improvise a write to a source.

| Runbook | When |
|---|---|
| [Source outage or revoked credential](source-outage.md) | A source is unreachable, rate-limited or its credential was revoked |
| [Stalled backfill or webhook gap](stalled-backfill.md) | Ingestion stopped advancing or events were missed |
| [Deletion or access incident](deletion-access-incident.md) | Suspected disclosure, a deletion request, or a revoked grant still served |
| [Provider degradation or excess spend](provider-degradation.md) | Model provider slow, failing or over budget |
| [Backup and restore](backup-restore.md) | Nightly backup, quarterly drill, real restore |

Common facts for every runbook:

- **Roles.** `migrate` runs as the owning role (release only). `ingest-fixture` (worker) and `review`/`query` (query) run as `archintel_app` members, which cannot own tables, bypass row security or delete. Infrastructure changes are made by a human operator, never by the agent (FR-004).
- **Signals.** `metricsText()` in `src/ops/metrics.ts` exposes `archintel_requests_total{operation,gate}`, `archintel_errors_total{operation,error_class}`, `archintel_fallback_total{reason}` and `archintel_request_duration_seconds{operation}`. The HTTP server (feature 015) serves it. Until then, read the audit trail: each `review` appends private-text-free events (`operation`, `gate`, `errorClass`, `ms`, `versions`) to the tenant's `audit_event` table.
- **SQL.** Row-level security is forced on every ledger table, even for the owner: start an operator session with `SELECT set_config('app.tenant', '<tenant>', false);` or every query returns zero rows.
- **Owner.** Platform lead owns deploy and restore. No named owner and escalation rota means no live release (spec 016 Assumptions). None is named yet.
