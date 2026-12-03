// Ledger port (feature 002): durable, tenant-isolated, immutable evidence. Two implementations
// run the same logical schema: LocalLedger (node:sqlite, one file per tenant) and PgLedger
// (PostgreSQL with row-level security). Callers pass the tenant from a verified principal only.
import type { Ingest } from '../ingest.ts';
import type { Claim, Corpus } from '../model.ts';
import type { AuditEvent } from '../policy/audit.ts';
import { hid, PublicError } from '../util.ts';

export interface WriteStats { inserted: number; skipped: number }
export interface Derivation { inputId: string; outputId: string; transformVersion: string; runId: string }
export interface Lineage { spans: string[]; premises: string[]; transforms: string[] }

/** Everything a stored ingest run needs besides the corpus, to rebuild an `Ingest`. */
export interface RunRecord {
  id: string;
  scenario: Ingest['scenario'];
  versions: Record<string, string>;
  limitations: string[];
  baselineCommit: string;
}

export interface Ledger {
  /** Idempotent: records already present (same identity) are skipped, never changed. */
  write(tenant: string, corpus: Corpus, run: RunRecord): Promise<WriteStats>;
  /** The tenant's records in first-written order; purged revisions and their spans excluded. */
  corpus(tenant: string): Promise<Corpus>;
  run(tenant: string, runId?: string): Promise<RunRecord | null>;
  lineage(tenant: string, outputId: string): Promise<Lineage>;
  /** Security deletion marker (feature 004 builds the full purge on this). */
  markPurged(tenant: string, revisionId: string, at: string): Promise<void>;
  /** Append-only audit trail (feature 005); events hold handles, never private text. */
  appendAudit(tenant: string, events: AuditEvent[]): Promise<void>;
  audit(tenant: string): Promise<AuditEvent[]>;
  close(): Promise<void>;
}

export const TENANT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export function checkTenant(tenant: string): string {
  if (!TENANT_RE.test(tenant)) throw new PublicError('BAD_TENANT', 'Tenant identifier is not valid.');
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

/** Rebuild an `Ingest` from the ledger for a tenant taken from a verified principal. */
export async function loadIngest(ledger: Ledger, tenant: string, runId?: string): Promise<Ingest> {
  const run = await ledger.run(tenant, runId);
  // Missing tenant data and forbidden data look the same to the caller.
  if (!run) throw new PublicError('POLICY_BLOCK', 'No evidence is available to this requester for export.');
  return { corpus: await ledger.corpus(tenant), versions: run.versions, limitations: run.limitations, scenario: run.scenario, baselineCommit: run.baselineCommit };
}

export const runRecord = (ingest: Ingest): RunRecord => ({
  id: hid('run', ingest.baselineCommit, ingest.versions, ingest.scenario),
  scenario: ingest.scenario, versions: ingest.versions, limitations: ingest.limitations, baselineCommit: ingest.baselineCommit,
});

/** Ledger location: a directory (local, one file per tenant) or a postgres:// URL (server). */
export async function openLedger(location: string): Promise<Ledger> {
  if (/^postgres(ql)?:\/\//.test(location)) {
    const { PgLedger } = await import('./pg.ts');
    return PgLedger.connect(location);
  }
  const { LocalLedger } = await import('./sqlite.ts');
  return new LocalLedger(location);
}
