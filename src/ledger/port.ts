// Ledger port (feature 002): durable, tenant-isolated, immutable evidence. Two implementations
// run the same logical schema: LocalLedger (node:sqlite, one file per tenant) and PgLedger
// (PostgreSQL with row-level security). Callers pass the tenant from a verified principal only.
import type { Ingest, Limitation } from '../ingest.ts';
import type { Claim, Corpus, SourceItem } from '../model.ts';
import { SYSTEM_PARTITION, type AuditEvent } from '../policy/audit.ts';
import { readTombstones } from '../purge/tombstone.ts';
import { hid, PublicError } from '../util.ts';
import { col, type Table } from './schema.ts';

export interface WriteStats { inserted: number; skipped: number }
export interface Derivation { inputId: string; outputId: string; transformVersion: string; runId: string }
export interface Lineage { spans: string[]; premises: string[]; transforms: string[] }

/** Everything a stored ingest run needs besides the corpus, to rebuild an `Ingest`. */
export interface RunRecord {
  id: string;
  scenario: Ingest['scenario'];
  versions: Record<string, string>;
  limitations: Limitation[];
  baselineCommit: string;
}

export const LEGACY_LIMITATIONS = 'Limitations recorded before they were scoped to items are withheld; re-run ingest.';
/** A stored run as written. Plain-string limitations predate scoping (#76): withheld behind one count-free line. */
export function storedRun(r: Record<string, unknown>): RunRecord {
  const run = r as unknown as RunRecord;
  const lim = run.limitations as unknown[];
  return lim.some((l) => typeof l === 'string') ? { ...run, limitations: [{ text: LEGACY_LIMITATIONS }] } : run;
}

/** Item head move. A revision moves the head (and the item's current scope, `parents`) only forward in source order (authoredAt); without one, only lifecycle changes. */
export interface Head { itemId: string; currentRevision?: string; lifecycle: SourceItem['lifecycle']; parents?: string[] }
export type StateTable = 'job' | 'quarantine' | 'coverage' | 'tombstone' | 'purge_job' | 'restore_fence';
/** Rows to delete by primary key (the key fields after tenant). */
export interface Removal { table: string; keys: Record<string, unknown>[] }
/** What a worker page commits besides its rows: the lineage run id, head moves and worker state upserts. */
export interface PageCommit { runId: string; heads: Head[]; state: { table: StateTable; rec: Record<string, unknown> }[] }

export interface Ledger {
  /** Idempotent: records already present (same identity) are skipped, never changed. */
  write(tenant: string, corpus: Corpus, run: RunRecord): Promise<WriteStats>;
  /** One transaction: rows (idempotent) and lineage, then head moves, then worker state upserts. All or nothing. */
  commit(tenant: string, corpus: Corpus, page: PageCommit): Promise<WriteStats>;
  /** Rows of one ledger table in first-written order, raw (purged revisions included): worker state, purge and inventory read through this. */
  state(tenant: string, table: string): Promise<Record<string, unknown>[]>;
  /** The tenant's records in first-written order; purged revisions and their spans excluded. */
  corpus(tenant: string): Promise<Corpus>;
  run(tenant: string, runId?: string): Promise<RunRecord | null>;
  lineage(tenant: string, outputId: string): Promise<Lineage>;
  /** Security deletion marker (feature 004 builds the full purge on this). */
  markPurged(tenant: string, revisionId: string, at: string): Promise<void>;
  /**
   * Purge only (feature 004): delete rows by key and mark snapshots redacted since capture, in one transaction.
   * PostgreSQL refuses it unless connected as the purge role; locally the delete guard opens for this transaction only.
   */
  remove(tenant: string, rows: Removal[], redact: string[]): Promise<Record<string, number>>;
  /** Append-only audit trail (feature 005); events hold handles, never private text. */
  appendAudit(tenant: string, events: AuditEvent[]): Promise<void>;
  audit(tenant: string): Promise<AuditEvent[]>;
  close(): Promise<void>;
}

export const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** `audit`: the caller only appends or reads audit events, so the tenant-less SYSTEM_PARTITION is allowed too. */
export function checkTenant(tenant: string, audit = false): string {
  if (!TENANT_RE.test(tenant) && !(audit && tenant === SYSTEM_PARTITION)) throw new PublicError('BAD_TENANT', 'Tenant identifier is not valid.');
  return tenant;
}

/** Reject ungrounded claims and dangling references before anything is stored. */
export function validateCorpus(c: Corpus, existing?: { spans: Set<string>; claims: Set<string> }) {
  const spans = new Set([...(existing?.spans ?? []), ...c.spans.map((s) => s.id)]);
  const claims = new Set([...(existing?.claims ?? []), ...c.claims.map((k) => k.id)]);
  const revs = new Set(c.revisions.map((r) => r.id));
  for (const s of c.spans) if (!revs.has(s.revisionId) && !existing) throw new PublicError('LEDGER_INVALID', `Span ${s.id} has no revision.`);
  for (const k of c.claims) {
    if (!k.evidence.length && !k.premises.length) throw new PublicError('LEDGER_INVALID', `Claim ${k.id} is ungrounded.`);
    for (const e of k.evidence) if (!spans.has(e)) throw new PublicError('LEDGER_INVALID', `Claim ${k.id} cites a missing span.`);
    for (const p of k.premises) if (!claims.has(p)) throw new PublicError('LEDGER_INVALID', `Claim ${k.id} has a missing premise.`);
  }
}

/** Lineage rows: span ← revision, claim ← spans and premises, snapshot ← revisions. */
export function derivations(c: Corpus, runId: string): Derivation[] {
  const out: Derivation[] = [];
  for (const s of c.spans) out.push({ inputId: s.revisionId, outputId: s.id, transformVersion: 'span', runId });
  for (const k of c.claims as Claim[]) for (const i of [...k.evidence, ...k.premises]) out.push({ inputId: i, outputId: k.id, transformVersion: k.createdBy, runId });
  for (const s of c.snapshots) for (const r of s.revisionIds) out.push({ inputId: r, outputId: s.id, transformVersion: 'snapshot', runId });
  return out;
}

/** A stale (older) revision never replaces a newer head or scope. Params: `headParams`. */
export const HEAD_SQL = `UPDATE item SET lifecycle = $3, current_revision = COALESCE(CAST($4 AS TEXT), current_revision), parents = COALESCE(CAST($5 AS TEXT), parents)
  WHERE tenant = $1 AND id = $2 AND (CAST($4 AS TEXT) IS NULL OR current_revision IS NULL OR current_revision = $4
    OR (SELECT authored_at FROM revision r WHERE r.tenant = $1 AND r.id = $4) > (SELECT authored_at FROM revision r WHERE r.tenant = $1 AND r.id = item.current_revision))`;

export const headParams = (tenant: string, h: Head) => [tenant, h.itemId, h.lifecycle, h.currentRevision ?? null, h.parents ? JSON.stringify(h.parents) : null];

/** Insert a worker state row or update only its mutable fields; a row with none is never changed. Params: tenant, then the table's fields. */
export function upsertSql(t: Table): string {
  const cols = ['tenant', ...t.fields].map(col);
  const update = t.mutable.length ? `DO UPDATE SET ${t.mutable.map((f) => `${col(f)} = excluded.${col(f)}`).join(', ')}` : 'DO NOTHING';
  return `INSERT INTO ${t.name} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})
    ON CONFLICT (${['tenant', ...t.key].map(col).join(', ')}) ${update}`;
}

/** Delete one row by key. Params: tenant, then the key fields. */
export const removeSql = (t: Table) => `DELETE FROM ${t.name} WHERE tenant = $1 AND ${t.key.map((k, i) => `${col(k)} = $${i + 2}`).join(' AND ')}`;
export const REDACT_SQL = 'UPDATE snapshot SET redacted_since_capture = 1 WHERE tenant = $1 AND id = $2';

/**
 * Rebuild an `Ingest` from the ledger for a tenant taken from a verified principal. A restored copy serves
 * nothing while fenced, or while the external tombstone log holds deletes it has not replayed (feature 004).
 */
export async function loadIngest(ledger: Ledger, tenant: string, runId?: string, tombstoneLog?: string): Promise<Ingest> {
  const replayed = new Set((await ledger.state(tenant, 'tombstone')).map((t) => t.id));
  if ((await ledger.state(tenant, 'restore_fence')).some((f) => f.state !== 'open')
    || (tombstoneLog && readTombstones(tombstoneLog, tenant).some((t) => !replayed.has(t.id)))) {
    throw new PublicError('UNAVAILABLE', 'Evidence is not available while the store is being restored.');
  }
  const run = await ledger.run(tenant, runId);
  // Missing tenant data and forbidden data look the same to the caller.
  if (!run) throw new PublicError('POLICY_BLOCK', 'No evidence is available to this requester for export.');
  const corpus = await ledger.corpus(tenant);
  return { corpus, versions: run.versions, limitations: run.limitations, scenario: run.scenario, baselineCommit: run.baselineCommit };
}

export const runRecord = (ingest: Ingest): RunRecord => ({
  id: hid('run', ingest.baselineCommit, ingest.versions, ingest.scenario, ingest.limitations), // new limitations make a new (latest) record
  scenario: ingest.scenario, versions: ingest.versions, limitations: ingest.limitations, baselineCommit: ingest.baselineCommit,
});

/**
 * Ledger location: a directory (local, one file per tenant) or a postgres:// URL (server). Only steps that write
 * evidence pass `create`; any other step on a missing local ledger or tenant fails with LEDGER_MISSING (#106).
 */
export async function openLedger(location: string, { create = false } = {}): Promise<Ledger> {
  if (/^postgres(ql)?:\/\//.test(location)) {
    const { PgLedger } = await import('./pg.ts');
    return PgLedger.connect(location);
  }
  const { LocalLedger } = await import('./sqlite.ts');
  return new LocalLedger(location, create);
}
