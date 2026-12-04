// PgLedger: PostgreSQL server mode. Tables are owned by the migration role; the application role
// `archintel_app` has no ownership, no BYPASSRLS, no DELETE and UPDATE only on mutable markers.
// The purge role `archintel_purge` (feature 004) is the application role plus DELETE on the derived
// stores and audit trail, and the only writer of purge and restore state; only the purge job logs in with it.
// FORCE ROW LEVEL SECURITY scopes every row to `app.tenant`, set per transaction from the
// verified principal; without it a session sees nothing.
import pg from 'pg';
import type { Corpus } from '../model.ts';
import type { AuditEvent } from '../policy/audit.ts';
import { PublicError, sha256 } from '../util.ts';
import { checkTenant, derivations, HEAD_SQL, headParams, REDACT_SQL, removeSql, storedRun, upsertSql, validateCorpus, type Ledger, type Lineage, type PageCommit, type Removal, type RunRecord, type WriteStats } from './port.ts';
import { col, corpusReader, fromRow, SCHEMA_VERSION, SPAN_SQL, TABLES, table, toRow, type Table } from './schema.ts';
import { LINEAGE_SQL, lineageOf, type LineageRow } from './sqlite.ts';

export const APP_ROLE = 'archintel_app';
export const PURGE_ROLE = 'archintel_purge';
const PAGE = 10_000; // rows per corpus read page (#94)
/** Stores a purge may delete from. Tombstones, runs and worker job state are never deleted. */
export const PURGE_DELETES = ['item', 'revision', 'span', 'claim', 'entity', 'snapshot', 'derivation', 'quarantine', 'audit_event'];

export function pgDDL(t: Table): string[] {
  const cols = ['tenant TEXT NOT NULL', ...t.fields.map((f) => `${col(f)} ${t.bool?.includes(f) ? 'INTEGER NOT NULL DEFAULT 0' : 'TEXT'}`), 'seq BIGINT GENERATED ALWAYS AS IDENTITY'];
  const out = [
    `CREATE TABLE IF NOT EXISTS ${t.name} (${cols.join(', ')}, PRIMARY KEY (${['tenant', ...t.key].map(col).join(', ')}))`,
    ...(t.optional ?? []).map((f) => `ALTER TABLE ${t.name} ADD COLUMN IF NOT EXISTS ${col(f)} TEXT`), // additive migration
    `ALTER TABLE ${t.name} ENABLE ROW LEVEL SECURITY`,
    `ALTER TABLE ${t.name} FORCE ROW LEVEL SECURITY`,
    `DROP POLICY IF EXISTS tenant_isolation ON ${t.name}`,
    `CREATE POLICY tenant_isolation ON ${t.name} USING (tenant = current_setting('app.tenant', true)) WITH CHECK (tenant = current_setting('app.tenant', true))`,
    `REVOKE ALL ON ${t.name} FROM PUBLIC`,
    `GRANT SELECT ON ${t.name} TO ${APP_ROLE}`,
    `GRANT INSERT ON ${t.name} TO ${t.purgeOnly ? PURGE_ROLE : APP_ROLE}`,
  ];
  if (t.unique) out.push(`CREATE UNIQUE INDEX IF NOT EXISTS ${t.name}_idem ON ${t.name} (tenant, ${t.unique.map(col).join(', ')})`);
  if (t.mutable.length) out.push(`GRANT UPDATE (${t.mutable.map(col).join(', ')}) ON ${t.name} TO ${t.purgeOnly ? PURGE_ROLE : APP_ROLE}`);
  if (PURGE_DELETES.includes(t.name)) out.push(`GRANT DELETE ON ${t.name} TO ${PURGE_ROLE}`);
  return out;
}

/** Run as the owning (migration) role during release only; never from the query or worker path. */
export async function migratePg(adminUrl: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('archintel_migrate'))`); // concurrent migrations run one at a time
    for (const r of [APP_ROLE, PURGE_ROLE]) await c.query(`DO $$ BEGIN CREATE ROLE ${r} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await c.query(`GRANT ${APP_ROLE} TO ${PURGE_ROLE}`);
    await c.query('CREATE TABLE IF NOT EXISTS archintel_meta (key TEXT PRIMARY KEY, value TEXT)');
    const v = Number((await c.query(`SELECT value FROM archintel_meta WHERE key = 'schema_version'`)).rows[0]?.value ?? 0);
    if (v > SCHEMA_VERSION) throw new PublicError('LEDGER_VERSION', 'Ledger was written by a newer version.');
    // An unchanged schema is a no-op: re-running ALTER/DROP POLICY takes exclusive locks that deadlock live writers.
    const ddl = [...TABLES.flatMap(pgDDL), `GRANT SELECT ON archintel_meta TO ${APP_ROLE}`];
    const digest = sha256(ddl.join(';\n'));
    const applied = (await c.query(`SELECT value FROM archintel_meta WHERE key = 'ddl_digest'`)).rows[0]?.value;
    if (applied !== digest || v !== SCHEMA_VERSION) {
      for (const s of ddl) await c.query(s);
      for (const [k, val] of [['schema_version', String(SCHEMA_VERSION)], ['ddl_digest', digest]]) {
        await c.query(`INSERT INTO archintel_meta VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [k, val]);
      }
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { await c.end(); }
}

export class PgLedger implements Ledger {
  readonly #pool: pg.Pool;
  private constructor(pool: pg.Pool) { this.#pool = pool; }
  static async connect(url: string): Promise<PgLedger> { return new PgLedger(new pg.Pool({ connectionString: url, max: 4 })); }

  /** One transaction bound to one tenant; RLS sees only that tenant's rows. */
  async tx<T>(tenant: string, fn: (q: pg.PoolClient) => Promise<T>, audit = false): Promise<T> {
    checkTenant(tenant, audit);
    const c = await this.#pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant', $1, true)`, [tenant]);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  async write(tenant: string, c: Corpus, run: RunRecord): Promise<WriteStats> {
    return this.#write(tenant, c, run.id, (put) => put(table('run'), run as never));
  }

  async commit(tenant: string, c: Corpus, page: PageCommit): Promise<WriteStats> {
    return this.#write(tenant, c, page.runId, async (_, q) => {
      for (const h of page.heads) await q.query(HEAD_SQL, headParams(tenant, h));
      for (const s of page.state) await q.query(upsertSql(table(s.table)), [tenant, ...toRow(table(s.table), s.rec)]);
    });
  }

  async state(tenant: string, name: string): Promise<Record<string, unknown>[]> {
    const t = table(name);
    return this.tx(tenant, async (q) => (await q.query(`SELECT * FROM ${t.name} ORDER BY seq`)).rows.map((r) => fromRow(t, r)));
  }

  #write(tenant: string, c: Corpus, runId: string, then: (put: (t: Table, rec: Record<string, unknown>) => Promise<void>, q: pg.PoolClient) => Promise<void>): Promise<WriteStats> {
    return this.tx(tenant, async (q) => {
      const ids = async (name: string) => new Set((await q.query(`SELECT id FROM ${name}`)).rows.map((r) => r.id as string));
      validateCorpus(c, { spans: await ids('span'), claims: await ids('claim') });
      const stats: WriteStats = { inserted: 0, skipped: 0 };
      const put = async (t: Table, rec: Record<string, unknown>) => {
        const fields = ['tenant', ...t.fields].map(col);
        const r = await q.query(`INSERT INTO ${t.name} (${fields.join(', ')}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(', ')}) ON CONFLICT DO NOTHING`,
          [tenant, ...toRow(t, rec)]);
        if (r.rowCount) stats.inserted++; else stats.skipped++;
      };
      for (const t of TABLES) if (t.corpusKey) for (const rec of c[t.corpusKey]) await put(t, rec as never);
      for (const d of derivations(c, runId)) await put(table('derivation'), d as never);
      await then(put, q);
      return stats;
    });
  }

  async corpus(tenant: string): Promise<Corpus> {
    return this.tx(tenant, async (q) => {
      // Keyset pages on seq, so only one page of raw rows is held beside the records (#94).
      const record = corpusReader();
      const read = async (t: Table, where = '', keep: (r: Record<string, unknown>) => boolean = () => true) => {
        const out: Record<string, unknown>[] = [];
        const sql = t.name === 'span' ? `${SPAN_SQL} WHERE s.seq > $1 ORDER BY s.seq LIMIT ${PAGE}` : `SELECT * FROM ${t.name} WHERE seq > $1 ${where} ORDER BY seq LIMIT ${PAGE}`;
        for (let last = 0, rows: Record<string, unknown>[]; ; last = Number(rows.at(-1)!.seq)) {
          rows = (await q.query(sql, [last])).rows;
          for (const row of rows) { const r = record(t, row); if (keep(r)) out.push(r); }
          if (rows.length < PAGE) return out;
        }
      };
      const revisions = await read(table('revision'), 'AND purged_at IS NULL');
      const live = new Set(revisions.map((r) => r.id));
      const items = await read(table('item')), spans = await read(table('span'), '', (s) => live.has(s.revisionId as string));
      const entities = await read(table('entity')); // before claims, so claims share the entity ID strings
      return {
        items, revisions, spans, claims: await read(table('claim')), entities,
        snapshots: (await read(table('snapshot'))).map((s) => ({ ...s, revisionIds: (s.revisionIds as string[]).filter((r) => live.has(r)) })),
      } as unknown as Corpus;
    });
  }

  async run(tenant: string, runId?: string): Promise<RunRecord | null> {
    return this.tx(tenant, async (q) => {
      const r = runId ? await q.query('SELECT * FROM run WHERE id = $1', [runId]) : await q.query('SELECT * FROM run ORDER BY seq DESC LIMIT 1');
      return r.rows[0] ? storedRun(fromRow(table('run'), r.rows[0])) : null;
    });
  }

  async lineage(tenant: string, outputId: string): Promise<Lineage> {
    return this.tx(tenant, async (q) => lineageOf((await q.query(LINEAGE_SQL, [tenant, outputId])).rows as LineageRow[]));
  }

  async markPurged(tenant: string, revisionId: string, at: string): Promise<void> {
    await this.tx(tenant, async (q) => {
      await q.query('UPDATE revision SET purged_at = $1, title = NULL WHERE id = $2 AND purged_at IS NULL', [at, revisionId]);
      await q.query('UPDATE snapshot SET redacted_since_capture = 1 WHERE revision_ids::jsonb ? $1', [revisionId]);
    });
  }

  async remove(tenant: string, rows: Removal[], redact: string[]): Promise<Record<string, number>> {
    return this.tx(tenant, async (q) => {
      const counts: Record<string, number> = {};
      for (const r of rows) {
        const t = table(r.table);
        for (const k of r.keys) counts[t.name] = (counts[t.name] ?? 0) + ((await q.query(removeSql(t), [tenant, ...t.key.map((f) => k[f])])).rowCount ?? 0);
      }
      for (const id of redact) await q.query(REDACT_SQL, [tenant, id]);
      return counts;
    });
  }

  async appendAudit(tenant: string, events: AuditEvent[]): Promise<void> {
    const t = table('audit_event');
    const fields = ['tenant', ...t.fields].map(col);
    const sql = `INSERT INTO audit_event (${fields.join(', ')}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(', ')})`;
    await this.tx(tenant, async (q) => { for (const e of events) await q.query(sql, [tenant, ...toRow(t, e as never)]); }, true);
  }

  async audit(tenant: string): Promise<AuditEvent[]> {
    return this.tx(tenant, async (q) => (await q.query('SELECT * FROM audit_event ORDER BY seq')).rows.map((r) => fromRow(table('audit_event'), r) as unknown as AuditEvent), true);
  }

  async close() { await this.#pool.end(); }
}
