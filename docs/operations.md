# Operations and release policy

The fixture milestone runs locally without network services. The pilot deployment is customer-controlled, per tenant, and requires a named service owner and incident escalation path. No operational target here is an observed production result.

## Deployment, CI and release

Use one versioned package for query and worker, non-root/read-only container filesystems, workload identities, private database/blob endpoints, networkless parsing, deny-by-default egress and pinned dependency lockfiles. Serve only internal authenticated traffic. Use migration credentials only during release; keep query/worker roles narrower. Infrastructure provisioning is a human-operated deployment process, not a feature granted to the agent.

On each PR: lint/types, schema and migration compatibility, unit/parser golden tests, source connector contract tests, denial/noninterference tests, snapshot replay, synthetic secret scan, dependency/license/SBOM checks and deterministic packet diff. On release candidate: sealed eval suite and provider-specific tests on approved synthetic content, quotas/failure simulation, restore drill and security sign-off for policy/connector changes. Pin model, prompt, parser, schema, catalog and provider policy versions. Promote staging → restricted pilot → opt-in expansion. Use additive migrations, dual-read before switching writers and rollback plan for each migration; do not roll back tombstones, ACL epochs or security fixes with application code.

## Capacity and telemetry

Initial test envelope: 50,000 eligible revisions per initial backfill, 5,000 wiki pages included, 20 repositories, 1,000 changes/day, ten concurrent queries. Synthetic sizing inputs: 20 KiB mean redacted source × 50,000 ≈ 0.95 GiB raw before versions, indexes, backups and replication. At a hypothetical four spans/revision expect 200,000 spans. Sample p95 item size, language skew, changed-revision rate, authorization fan-out and storage amplification; size disk from actual measurements with 30% spare, not this arithmetic alone. Start load test on two 2-vCPU/4-GiB application processes and a 4-vCPU/16-GiB database, record results and resize. Fail gracefully for >1 MiB text in pilot; flag rather than truncate silently.

| Indicator and provisional alert | Action / owner |
|---|---|
| Oldest scheduled change, p50/p95 event-to-index lag; p95 >30 min for two intervals | Connector on-call separates backfill from live queue, lowers concurrency on 429 and prioritizes revocations |
| Failure count by adapter/error class, retry saturation and reconciliation age >24 h | Source owner checks credentials, pagination and quota; mark affected coverage partial |
| Source authorization unknown rate, map failures, cross-tenant denial anomalies | IAM/security checks delegated flow; freeze source on suspected leakage, never grant from stale cache |
| Retrieval/model/final-check latency, timeout and fallback rate; p95 misses target in two 100-query windows | Platform lead profiles stages; reduce span count or disable generation, not final authorization |
| Cost = input/output tokens × approved model rates + retrieval/compute/storage; daily burn ≥80% of approved cap | Finance owner notified; at cap route to templates. Include failures, model retries, embedding/reindex work if applicable |
| Evaluation version and critical regressions | Release owner blocks rollout, rolls back model/prompt tuple; security regressions require investigation before reopen |

Structured audit fields: pseudonymous principal and item handles, tenant, request/run ID, operation, purpose, gate result, policy epoch, error class, timing, versions and token counts (implemented as `AUDIT_FIELDS` in `src/policy/audit.ts`; handles are HMACs under a per-tenant key derived from `ARCHINTEL_AUDIT_KEY`). Do not log questions, URLs with titles, snippets, SQL values, raw prompts, responses, secrets or evidence bodies by default. Restrict audit access and avoid item/subject IDs as metric labels. Dashboard: freshness, errors, revocation queue, latency, cost and eval status; test with canaries.

## Runbooks

Step-by-step procedures with the commands that exist today: [`docs/runbooks/`](runbooks/README.md).

- **Source outage / revoked credential:** Pause scope and imports, deny unverifiable reads, keep other authorized sources usable. Re-enable only after delegated allow/deny checks and reconciliation complete.
- **Backfill stalled / webhook gap:** Inspect checkpoint and quota without source text, replay from overlap watermark, reconcile completeness, compare checksums and tombstones; never mark omissions retired.
- **Deletion / access incident:** Follow `security-and-privacy.md`; quarantine first, trace derivative IDs, verify active-store purge and restore fencing. Security/data owner signs reopening.
- **Provider degradation or excess spend:** Disable egress flag, switch to templates, return partial status. Re-enable after synthetic correctness/cost regression suite and budget approval.
- **Backup / restore:** Nightly encrypted DB/blob snapshots, separate deletion event log and tenant key controls; restore quarterly and before first live pilot into an isolated environment. Check schema/version, replay all post-backup revocations and deletes, revalidate source visibility, rebuild derived indexes, run T07/T12/T13, then reopen. RPO ≤24 h and RTO ≤4 h are drill targets, not guarantees.
- **Ownership:** Platform lead owns deploy/restore and service SLOs; connector maintainers own upstream changes; IAM and security own policy decisions; data owner handles retention/export; catalog steward owns semantics; two architecture reviewers own evaluation labels. No staffed escalation means no live release.
