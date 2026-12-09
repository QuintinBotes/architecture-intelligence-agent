// Lineage walk (feature 004): from a tombstoned item to every row derived from it, following the
// `derivation` table forward (revision → spans and snapshots, spans → claims, claims → claims).
import type { Ledger, Removal } from '../ledger/port.ts';
import { table } from '../ledger/schema.ts';
import { buried, type Tombstone } from '../ledger/tombstone.ts';

/** Every store that can hold an item or something derived from it. */
export const STORES = ['item', 'revision', 'span', 'claim', 'entity', 'snapshot', 'derivation', 'quarantine'] as const;
type Row = Record<string, any>;
export type Stores = Record<(typeof STORES)[number], Row[]>;

// shortcut: reads whole tables per purge run; index derivation by input when tenants exceed ~1M rows.
export async function readStores(L: Ledger, tenant: string): Promise<Stores> {
  return Object.fromEntries(await Promise.all(STORES.map(async (s) => [s, await L.state(tenant, s)]))) as Stores;
}

export interface Plan { revisions: Set<string>; deletes: Removal[]; redact: string[] }

/** Rows to delete for one tombstone. Revisions authored after the delete are a new life of the item and stay. */
export function lineagePlan(s: Stores, t: Tombstone): Plan {
  const revisions = new Set(s.revision.filter((r) => r.itemId === t.itemId && buried(t, r.authoredAt)).map((r) => r.id as string));
  const dead = new Set(revisions);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of s.derivation) if (dead.has(d.inputId) && !dead.has(d.outputId)) { dead.add(d.outputId); grew = true; }
  }
  // A snapshot that also holds surviving revisions is kept and marked redacted since capture; it says nothing about what.
  const redact = s.snapshot.filter((x) => dead.has(x.id) && !(x.revisionIds as string[]).every((r) => revisions.has(r))).map((x) => x.id as string);
  for (const id of redact) dead.delete(id);
  const survivors = s.claim.filter((k) => !dead.has(k.id));
  const named = new Set(survivors.flatMap((k) => [k.subject, k.object]));
  const deadClaims = s.claim.filter((k) => dead.has(k.id));
  const itemGone = s.revision.every((r) => r.itemId !== t.itemId || revisions.has(r.id));
  const pick = (name: (typeof STORES)[number], rows: Row[]): Removal => ({ table: name, keys: rows.map((r) => Object.fromEntries(table(name).key.map((k) => [k, r[k]]))) });
  return {
    revisions, redact,
    deletes: [
      pick('derivation', s.derivation.filter((d) => dead.has(d.inputId) || dead.has(d.outputId))),
      pick('claim', deadClaims),
      pick('entity', s.entity.filter((e) => !named.has(e.id) && deadClaims.some((k) => k.subject === e.id || k.object === e.id))),
      pick('span', s.span.filter((x) => dead.has(x.id))),
      pick('snapshot', s.snapshot.filter((x) => dead.has(x.id))),
      pick('revision', s.revision.filter((r) => revisions.has(r.id))),
      pick('quarantine', itemGone ? s.quarantine.filter((q) => q.itemId === t.itemId) : []),
      pick('item', itemGone ? s.item.filter((i) => i.id === t.itemId) : []),
    ],
  };
}

/** Inventory: what still traces back to a tombstoned item, or dangles after a purge. Empty means clean. */
export function inventory(s: Stores, tombs: Tombstone[]): string[] {
  const out: string[] = [];
  for (const t of tombs) {
    const live = s.revision.filter((r) => r.itemId === t.itemId);
    if (live.some((r) => buried(t, r.authoredAt))) out.push(`${t.id}: revision`);
    if (!live.length && s.item.some((i) => i.id === t.itemId)) out.push(`${t.id}: item`);
    if (!live.length && s.quarantine.some((q) => q.itemId === t.itemId)) out.push(`${t.id}: quarantine`);
  }
  const ids = (rows: Row[]) => new Set(rows.map((r) => r.id as string));
  const [revs, spans, claims, snaps] = [ids(s.revision), ids(s.span), ids(s.claim), ids(s.snapshot)];
  const named = new Set(s.claim.flatMap((k) => [k.subject, k.object]));
  if (s.span.some((x) => !revs.has(x.revisionId))) out.push('span: dangling revision');
  if (s.claim.some((k) => k.evidence.some((e: string) => !spans.has(e)) || k.premises.some((p: string) => !claims.has(p)))) out.push('claim: dangling evidence');
  if (s.derivation.some((d) => !(revs.has(d.inputId) || spans.has(d.inputId) || claims.has(d.inputId)) || !(spans.has(d.outputId) || claims.has(d.outputId) || snaps.has(d.outputId)))) out.push('derivation: dangling');
  if (s.snapshot.some((x) => !x.redactedSinceCapture && x.revisionIds.some((r: string) => !revs.has(r)))) out.push('snapshot: unmarked redaction');
  if (s.entity.some((e) => !named.has(e.id))) out.push('entity: orphan');
  return out;
}
