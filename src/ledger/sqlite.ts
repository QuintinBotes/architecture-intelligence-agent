// LocalLedger: node:sqlite, one database file per tenant under a data directory. A request opens
// only its own tenant's file, so isolation does not depend on query filters (they are kept too).
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Corpus } from '../model.ts';
import { SYSTEM_PARTITION, type AuditEvent } from '../policy/audit.ts';
import { PublicError } from '../util.ts';
import { checkTenant, derivations, HEAD_SQL, headParams, REDACT_SQL, removeSql, storedRun, upsertSql, validateCorpus, type Ledger, type Lineage, type PageCommit, type Removal, type RunRecord, type WriteStats } from './port.ts';
import { col, corpusReader, fromRow, SCHEMA_VERSION, SPAN_SQL, TABLES, table, toRow, type Table } from './schema.ts';

/** `$n` placeholders (PostgreSQL) as SQLite's numbered `?n`. */
const positional = (sql: string) => sql.replace(/\$(\d+)/g, '?$1');

export function sqliteDDL(t: Table): string[] {
  const cols = ['tenant TEXT NOT NULL', ...t.fields.map((f) => `${col(f)} ${t.bool?.includes(f) ? 'INTEGER NOT NULL DEFAULT 0' : 'TEXT'}`)];
  const pk = ['tenant', ...t.key].map(col).join(', ');
  const out = [`CREATE TABLE IF NOT EXISTS ${t.name} (${cols.join(', ')}, PRIMARY KEY (${pk}))`];
  if (t.unique) out.push(`CREATE UNIQUE INDEX IF NOT EXISTS ${t.name}_idem ON ${t.name} (tenant, ${t.unique.map(col).join(', ')})`);
  const frozen = t.fields.filter((f) => !t.mutable.includes(f)).map(col);
  // Immutable columns: any UPDATE touching them aborts. Purge may only set the mutable markers.
  // Recreated on open, so a column that became mutable (item.parents, feature 004) is writable in older files too.
  out.push(`DROP TRIGGER IF EXISTS ${t.name}_immutable`);
  out.push(`CREATE TRIGGER ${t.name}_immutable BEFORE UPDATE OF tenant, ${frozen.join(', ')} ON ${t.name}
    BEGIN SELECT RAISE(ABORT, 'ledger: ${t.name} is immutable'); END`);
  out.push(`CREATE TRIGGER IF NOT EXISTS ${t.name}_nodelete BEFORE DELETE ON ${t.name}
    WHEN (SELECT value FROM meta WHERE key = 'allow_delete') IS NOT '1'
    BEGIN SELECT RAISE(ABORT, 'ledger: ${t.name} rows are removed only by purge'); END`);
  return out;
}

const ledgerMissing = () => new PublicError('LEDGER_MISSING', 'No ledger exists at this location for this tenant; a worker step creates it.');

export class LocalLedger implements Ledger {
  readonly #dir: string;
  readonly #dbs = new Map<string, DatabaseSync>();
  readonly #create: boolean;
  /** `create: false` (read and purge steps, #106): open only a tenant file a write step made; the tenant-less audit partition may start in an existing ledger. */
  constructor(dir: string, create = true) {
    if (!create && !existsSync(dir)) throw ledgerMissing();
    this.#dir = dir;
    this.#create = create;
  }

  /** Open (and migrate) the tenant's database. Exposed for tests and purge (feature 004). */
  db(tenant: string, audit = false): DatabaseSync {
    checkTenant(tenant, audit);
    let db = this.#dbs.get(tenant);
    if (db) return db;
    const file = join(this.#dir, `${tenant}.db`);
    if (!this.#create && tenant !== SYSTEM_PARTITION && !existsSync(file)) throw ledgerMissing();
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    db = new DatabaseSync(file);
    // Concurrent query processes share the file: wait (bounded) for a writer instead of failing.
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    const v = Number((db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value?: string } | undefined)?.value ?? 0);
    if (v > SCHEMA_VERSION) throw new PublicError('LEDGER_VERSION', 'Ledger was written by a newer version.');
    db.exec('BEGIN IMMEDIATE'); // take the write lock up front so busy_timeout applies
    // Additive migration: optional columns a later schema version added (SQLite has no ADD COLUMN IF NOT EXISTS).
    for (const t of TABLES) for (const f of t.optional ?? []) {
      const have = (db.prepare(`SELECT name FROM pragma_table_info('${t.name}')`).all() as { name: string }[]).map((r) => r.name);
      if (have.length && !have.includes(col(f))) db.exec(`ALTER TABLE ${t.name} ADD COLUMN ${col(f)} TEXT`);
    }
    for (const t of TABLES) for (const s of sqliteDDL(t)) db.exec(s);
    db.prepare(`INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(SCHEMA_VERSION));
    db.exec('COMMIT');
    this.#dbs.set(tenant, db);
    return db;
  }

  async write(tenant: string, c: Corpus, run: RunRecord): Promise<WriteStats> {
    return this.#write(tenant, c, run.id, (put) => put(table('run'), run as never));
  }

  async commit(tenant: string, c: Corpus, page: PageCommit): Promise<WriteStats> {
    return this.#write(tenant, c, page.runId, (_, db) => {
      for (const h of page.heads) db.prepare(positional(HEAD_SQL)).run(...(headParams(tenant, h) as never[]));
      for (const s of page.state) db.prepare(positional(upsertSql(table(s.table)))).run(tenant, ...(toRow(table(s.table), s.rec) as never[]));
    });
  }

  async state(tenant: string, name: string): Promise<Record<string, unknown>[]> {
    const t = table(name);
    return (this.db(tenant).prepare(`SELECT * FROM ${t.name} WHERE tenant = ? ORDER BY rowid`).all(tenant) as Record<string, unknown>[]).map((r) => fromRow(t, r));
  }

  #write(tenant: string, c: Corpus, runId: string, then: (put: (t: Table, rec: Record<string, unknown>) => void, db: DatabaseSync) => void): WriteStats {
    const db = this.db(tenant);
    const ids = (name: string) => new Set((db.prepare(`SELECT id FROM ${name} WHERE tenant = ?`).all(tenant) as { id: string }[]).map((r) => r.id));
    validateCorpus(c, { spans: ids('span'), claims: ids('claim') });
    const stats: WriteStats = { inserted: 0, skipped: 0 };
    const put = (t: Table, rec: Record<string, unknown>) => {
      const fields = ['tenant', ...t.fields].map(col);
      const r = db.prepare(`INSERT INTO ${t.name} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`)
        .run(tenant, ...(toRow(t, rec) as never[]));
      if (r.changes) stats.inserted++; else stats.skipped++;
    };
    db.exec('BEGIN');
    try {
      for (const t of TABLES) if (t.corpusKey) for (const rec of c[t.corpusKey]) put(t, rec as never);
      for (const d of derivations(c, runId)) put(table('derivation'), d as never);
      then(put, db);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return stats;
  }

  async corpus(tenant: string): Promise<Corpus> {
    const db = this.db(tenant);
    // Rows stream one at a time, so the peak is one copy of the corpus rather than raw rows plus records (#94).
    const record = corpusReader();
    const read = (t: Table, where = '', keep: (r: Record<string, unknown>) => boolean = () => true) => {
      const out: Record<string, unknown>[] = [];
      const sql = t.name === 'span' ? `${SPAN_SQL} WHERE s.tenant = ? ORDER BY s.rowid` : `SELECT * FROM ${t.name} WHERE tenant = ? ${where} ORDER BY rowid`;
      for (const row of db.prepare(sql).iterate(tenant)) {
        const r = record(t, row as Record<string, unknown>);
        if (keep(r)) out.push(r);
      }
      return out;
    };
    const revisions = read(table('revision'), 'AND purged_at IS NULL');
    const live = new Set(revisions.map((r) => r.id));
    const items = read(table('item')), spans = read(table('span'), '', (s) => live.has(s.revisionId as string));
    const entities = read(table('entity')); // before claims, so claims share the entity ID strings
    return {
      items, revisions, spans, claims: read(table('claim')), entities,
      snapshots: read(table('snapshot')).map((s) => ({ ...s, revisionIds: (s.revisionIds as string[]).filter((r) => live.has(r)) })),
    } as unknown as Corpus;
  }

  async run(tenant: string, runId?: string): Promise<RunRecord | null> {
    const db = this.db(tenant);
    const row = (runId
      ? db.prepare('SELECT * FROM run WHERE tenant = ? AND id = ?').get(tenant, runId)
      : db.prepare('SELECT * FROM run WHERE tenant = ? ORDER BY rowid DESC LIMIT 1').get(tenant)) as Record<string, unknown> | undefined;
    return row ? storedRun(fromRow(table('run'), row)) : null;
  }

  async lineage(tenant: string, outputId: string): Promise<Lineage> {
    const rows = this.db(tenant).prepare(LINEAGE_SQL.replaceAll('$1', ':t').replaceAll('$2', ':o')).all({ t: tenant, o: outputId }) as unknown as LineageRow[];
    return lineageOf(rows);
  }

  async markPurged(tenant: string, revisionId: string, at: string): Promise<void> {
    const db = this.db(tenant);
    db.exec('BEGIN');
    db.prepare('UPDATE revision SET purged_at = ?, title = NULL WHERE tenant = ? AND id = ? AND purged_at IS NULL').run(at, tenant, revisionId);
    db.prepare(`UPDATE snapshot SET redacted_since_capture = 1 WHERE tenant = ? AND EXISTS (SELECT 1 FROM json_each(snapshot.revision_ids) WHERE value = ?)`).run(tenant, revisionId);
    db.exec('COMMIT');
  }

  async remove(tenant: string, rows: Removal[], redact: string[]): Promise<Record<string, number>> {
    const db = this.db(tenant);
    const counts: Record<string, number> = {};
    db.exec('BEGIN');
    try {
      // The delete guard opens inside this transaction only and is closed before commit: no other writer ever sees it open.
      db.exec(`INSERT INTO meta (key, value) VALUES ('allow_delete', '1') ON CONFLICT(key) DO UPDATE SET value = '1'`);
      for (const r of rows) {
        const t = table(r.table);
        const del = db.prepare(positional(removeSql(t)));
        for (const k of r.keys) counts[t.name] = (counts[t.name] ?? 0) + Number(del.run(tenant, ...(t.key.map((f) => k[f]) as never[])).changes);
      }
      for (const id of redact) db.prepare(positional(REDACT_SQL)).run(tenant, id);
      db.exec(`DELETE FROM meta WHERE key = 'allow_delete'`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return counts;
  }

  async appendAudit(tenant: string, events: AuditEvent[]): Promise<void> {
    const db = this.db(tenant, true);
    const t = table('audit_event');
    const fields = ['tenant', ...t.fields].map(col);
    const insert = db.prepare(`INSERT INTO audit_event (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`);
    db.exec('BEGIN');
    try { for (const e of events) insert.run(tenant, ...(toRow(t, e as never) as never[])); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  async audit(tenant: string): Promise<AuditEvent[]> {
    const rows = this.db(tenant, true).prepare('SELECT * FROM audit_event WHERE tenant = ? ORDER BY rowid').all(tenant) as Record<string, unknown>[];
    return rows.map((r) => fromRow(table('audit_event'), r) as unknown as AuditEvent);
  }

  async close() { for (const db of this.#dbs.values()) db.close(); this.#dbs.clear(); }
}

export interface LineageRow { input_id: string; transform_version: string; kind: 'span' | 'claim' | 'revision' }
/** Inputs of one output, classified by the table that holds them. Params: tenant, output, tenant, tenant. */
export const LINEAGE_SQL = `SELECT d.input_id, d.transform_version,
  CASE WHEN EXISTS (SELECT 1 FROM span s WHERE s.tenant = $1 AND s.id = d.input_id) THEN 'span'
       WHEN EXISTS (SELECT 1 FROM claim k WHERE k.tenant = $1 AND k.id = d.input_id) THEN 'claim' ELSE 'revision' END AS kind
  FROM derivation d WHERE d.tenant = $1 AND d.output_id = $2 ORDER BY d.input_id`;

export function lineageOf(rows: LineageRow[]): Lineage {
  return {
    spans: rows.filter((r) => r.kind === 'span').map((r) => r.input_id),
    premises: rows.filter((r) => r.kind === 'claim').map((r) => r.input_id),
    transforms: [...new Set(rows.map((r) => r.transform_version))].sort(),
  };
}
