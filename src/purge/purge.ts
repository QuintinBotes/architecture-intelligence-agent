// Purge job (feature 004). Hiding happens synchronously when the delete syncs (lifecycle `deleted`
// plus a tombstone, in one commit); this job then removes everything derived from tombstoned items
// through lineage, clears managed export staging, expires audit events past `retainUntil`, and
// verifies with an inventory scan. Idempotent: a re-run over a clean store deletes nothing.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MARKER } from '../demo.ts';
import type { Ledger } from '../ledger/port.ts';
import type { Corpus } from '../model.ts';
import { hid } from '../util.ts';
import { inventory, lineagePlan, readStores, STORES } from './lineage.ts';
import { buried, readTombstones, type Tombstone } from '../ledger/tombstone.ts';

export const EMPTY: Corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };

export interface PurgeOptions { now: string; log?: string; staging?: string }
export interface PurgeReport { replayed: number; tombstones: number; removed: Record<string, number>; redacted: number; outputs: number; failures: string[] }

/** Import log tombstones the ledger lacks (a restored older copy) and hide their items, unless the item has a newer life. */
export async function replay(L: Ledger, tenant: string, log: Tombstone[]): Promise<number> {
  const have = new Set((await L.state(tenant, 'tombstone')).map((t) => t.id));
  const missing = log.filter((t) => !have.has(t.id));
  if (!missing.length) return 0;
  const [items, revs] = [await L.state(tenant, 'item'), await L.state(tenant, 'revision')];
  const heads = missing.flatMap((t) => {
    const item = items.find((i) => i.id === t.itemId);
    const cur = revs.find((r) => r.id === item?.currentRevision);
    return item && buried(t, (cur?.authoredAt ?? null) as string | null) ? [{ itemId: t.itemId, lifecycle: 'deleted' as const }] : [];
  });
  await L.commit(tenant, EMPTY, { runId: 'replay', heads, state: missing.map((t) => ({ table: 'tombstone' as const, rec: { ...t } })) });
  return missing.length;
}

/** Run with a ledger opened as the purge role (PostgreSQL); the application role cannot delete. */
export async function purge(L: Ledger, tenant: string, o: PurgeOptions): Promise<PurgeReport> {
  const replayed = o.log ? await replay(L, tenant, readTombstones(o.log, tenant)) : 0;
  const tombs = (await L.state(tenant, 'tombstone')) as unknown as Tombstone[];
  // shortcut: every run re-walks every tombstone (idempotent, cheap at pilot scale); keep a high-water mark past thousands.
  const before = await readStores(L, tenant);
  const plans = tombs.map((t) => lineagePlan(before, t));
  const expired = (await L.state(tenant, 'audit_event')).filter((e) => Date.parse(e.retainUntil as string) <= Date.parse(o.now));
  const redact = [...new Set(plans.flatMap((p) => p.redact))];
  const removed = await L.remove(tenant, [...plans.flatMap((p) => p.deletes), { table: 'audit_event', keys: expired.map((e) => ({ id: e.id })) }], redact);
  const outputs = o.staging ? sweepOutputs(o.staging, new Set(plans.flatMap((p) => [...p.revisions]))) : 0;
  const after = await readStores(L, tenant);
  const failures = [...inventory(after, tombs), ...(o.staging ? staleOutputs(o.staging, new Set(after.revision.map((r) => r.id))) : [])];
  const verified = failures.length ? 'dirty' : 'clean';
  const jobs = new Map((await L.state(tenant, 'purge_job')).map((j) => [j.tombstoneId, j]));
  const state = tombs.flatMap((t, i) => {
    const counts = Object.fromEntries(plans[i].deletes.filter((d) => d.keys.length).map((d) => [d.table, d.keys.length]));
    const job = jobs.get(t.id);
    return job && !Object.keys(counts).length && job.verified === verified ? []
      : [{ table: 'purge_job' as const, rec: { id: hid('purge', t.id), tombstoneId: t.id, state: 'done', stores: [...STORES, 'export-staging'], counts, verified, at: o.now } }];
  });
  if (state.length) await L.commit(tenant, EMPTY, { runId: 'purge', heads: [], state });
  return { replayed, tombstones: tombs.length, removed, redacted: redact.length, outputs, failures };
}

const markerOf = (dir: string): { epoch: number; revisions: string[] } | null => {
  try { return JSON.parse(readFileSync(join(dir, MARKER), 'utf8')); } catch { return null; }
};
const outputDirs = (root: string) => existsSync(root) ? readdirSync(root).map((n) => join(root, n)).filter((d) => existsSync(join(d, MARKER))) : [];

/**
 * Managed export staging: remove outputs computed from a dead revision or under a policy epoch older
 * than `epoch` (revocation). An output whose provenance cannot be read is removed too.
 */
export function sweepOutputs(root: string, dead: Set<string>, epoch = 0): number {
  let n = 0;
  for (const dir of outputDirs(root)) {
    const m = markerOf(dir);
    if (!m || m.epoch < epoch || m.revisions.some((r) => dead.has(r))) { rmSync(dir, { recursive: true, force: true }); n++; }
  }
  return n;
}

const staleOutputs = (root: string, live: Set<string>) =>
  outputDirs(root).some((d) => !markerOf(d) || markerOf(d)!.revisions.some((r) => !live.has(r))) ? ['export-staging: stale output'] : [];
