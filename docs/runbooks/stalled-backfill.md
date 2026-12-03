# Stalled backfill or webhook gap

**Trigger:** p95 event-to-index lag over 30 min for two intervals, the oldest scheduled change keeps ageing, or a webhook delivery gap is reported.

**Principle:** inspect checkpoints and quota without reading source text; replay from an overlap watermark; never mark omissions as retired.

1. **Find the last good run.** Runs are immutable rows in the ledger:
   ```sql
   SELECT id, baseline_commit, versions FROM run ORDER BY seq DESC LIMIT 5;  -- as the operator, per tenant
   ```
   Locally: `node src/cli.ts review …` reads the latest run; a missing run returns the same `POLICY_BLOCK` as forbidden data, by design.
2. **Check quota, not content.** Look at adapter error classes (rate limit vs auth vs parse) in the audit trail and worker logs. Lower worker concurrency on 429s; separate backfill from the live queue (feature 003 scheduling; the fixture worker is single-shot).
3. **Replay.** Re-run the worker for the scope. Writes are idempotent: existing records are skipped, never changed, so replay over an overlap is safe:
   ```sh
   node src/cli.ts ingest-fixture --ledger "$LEDGER"   # pilot: docker compose run --rm worker
   ```
   The output names the run ID; a replay of identical inputs yields the same ID.
4. **Reconcile.** Compare revision counts and body digests for the scope before and after. Tombstones (feature 004) must still hold after replay; never resurrect a purged revision.
5. **Close** when lag is back under target for two intervals. If a gap cannot be filled, coverage for the scope stays `partial` and the gap is named in packet limitations.

**Owner:** connector on-call.
