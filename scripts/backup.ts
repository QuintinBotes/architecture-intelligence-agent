#!/usr/bin/env node
// Backup, restore and the restore drill (feature 016, docs/runbooks/backup-restore.md).
//   node scripts/backup.ts backup-local <ledger-dir> <backup-dir>     consistent copy of every tenant file
//   node scripts/backup.ts restore-local <backup-dir> <ledger-dir>    into an empty directory only
//   node scripts/backup.ts backup-pg <postgres-url> <file>            pg_dump custom format
//   node scripts/backup.ts restore-pg <file> <postgres-url>           pg_restore into an empty database
//   node scripts/backup.ts drill [--pg <superuser-url>] [--report <file>]
// pg_dump/pg_restore run from the pinned postgres image through Docker. Passwords travel in PG*
// environment variables, never on a command line.
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import type { Ingest } from '../src/ingest.ts';
import { runRecord, type Ledger } from '../src/ledger/port.ts';
import { migratePg, PgLedger } from '../src/ledger/pg.ts';
import { SCHEMA_VERSION, TABLES } from '../src/ledger/schema.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';

const PG_IMAGE = 'postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d';

/** VACUUM INTO gives a consistent copy of a live WAL-mode database; a plain file copy may not. */
export function backupLocal(ledgerDir: string, backupDir: string): number {
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  let bytes = 0;
  for (const f of readdirSync(ledgerDir).filter((f) => f.endsWith('.db'))) {
    const db = new DatabaseSync(join(ledgerDir, f));
    try { db.prepare('VACUUM INTO ?').run(join(backupDir, f)); } finally { db.close(); }
    bytes += statSync(join(backupDir, f)).size;
  }
  return bytes;
}

export function restoreLocal(backupDir: string, ledgerDir: string) {
  if (existsSync(ledgerDir) && readdirSync(ledgerDir).length) throw new Error(`refusing to restore into non-empty ${ledgerDir}`);
  mkdirSync(ledgerDir, { recursive: true, mode: 0o700 });
  // Backup files are self-contained (no -wal/-shm), so a file copy is a complete restore.
  for (const f of readdirSync(backupDir).filter((f) => f.endsWith('.db'))) copyFileSync(join(backupDir, f), join(ledgerDir, f));
}

/**
 * Run pg_dump or pg_restore from the pinned postgres image, with stdin/stdout bound to files. Tools on
 * PATH are not used: a newer client writes settings an older server rejects (pg_dump 17 → server 16).
 * shortcut: the image's major version must match the server's; parameterize when servers differ.
 */
function pgTool(tool: 'pg_dump' | 'pg_restore', url: string, args: string[], io: { stdin?: string; stdout?: string }) {
  const u = new URL(url);
  // Inside a container, the host's localhost is host.docker.internal.
  const host = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) ? 'host.docker.internal' : u.hostname;
  const env = { ...process.env, PGHOST: host, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)) || 'postgres' };
  const names = ['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'];
  const argv = ['run', '--rm', '-i', '--add-host=host.docker.internal:host-gateway', ...names.flatMap((n) => ['-e', n]), PG_IMAGE, tool, ...args];
  const fin = io.stdin ? openSync(io.stdin, 'r') : 'ignore';
  const fout = io.stdout ? openSync(io.stdout, 'w', 0o600) : 'ignore';
  try {
    const r = spawnSync('docker', argv, { env, stdio: [fin, fout, 'pipe'], encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${tool} failed: ${(r.stderr || r.error?.message || '').split('\n')[0]}`);
  } finally { for (const fd of [fin, fout]) if (typeof fd === 'number') closeSync(fd); }
}

export const backupPg = (url: string, file: string) => { pgTool('pg_dump', url, ['--format=custom', '--no-password'], { stdout: file }); return statSync(file).size; };
export const restorePg = (file: string, url: string) => pgTool('pg_restore', url, ['--exit-on-error', '--no-password', '--dbname', new URL(url).pathname.slice(1) || 'postgres'], { stdin: file });

export interface DrillResult { backupMs: number; restoreMs: number; verifyMs: number; bytes: number; schemaVersion: number; corpusEqual: boolean; rowSecurityForced?: boolean }

/** #171: a drill error names its step, so a lost connection says where it happened. */
const step = async <T>(name: string, fn: () => T | Promise<T>): Promise<T> => {
  try { return await fn(); } catch (e) { throw new Error(`restore drill, ${name}: ${(e as Error).message}`, { cause: e }); }
};

const time = async <T>(fn: () => T | Promise<T>): Promise<[T, number]> => { const t = performance.now(); const v = await fn(); return [v, Math.round(performance.now() - t)]; };

async function sameLedger(a: Ledger, b: Ledger, tenant: string, produced: Ingest) {
  const [ca, cb] = [await a.corpus(tenant), await b.corpus(tenant)];
  return isDeepStrictEqual(ca, cb) && isDeepStrictEqual(cb, produced.corpus) && isDeepStrictEqual(await a.run(tenant), await b.run(tenant)) && isDeepStrictEqual(await a.audit(tenant), await b.audit(tenant));
}

/** Local drill: write the ingest to a source ledger, back it up, restore into `work/restored`, compare. */
export async function drillLocal(produced: Ingest, tenant: string, work: string): Promise<DrillResult> {
  const src = new LocalLedger(join(work, 'source'));
  await src.write(tenant, produced.corpus, runRecord(produced));
  const [bytes, backupMs] = await time(() => backupLocal(join(work, 'source'), join(work, 'backup')));
  const [, restoreMs] = await time(() => restoreLocal(join(work, 'backup'), join(work, 'restored')));
  const dst = new LocalLedger(join(work, 'restored'));
  try {
    const [corpusEqual, verifyMs] = await time(() => sameLedger(src, dst, tenant, produced));
    const v = (dst.db(tenant).prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).get() as { value: string }).value;
    return { backupMs, restoreMs, verifyMs, bytes, schemaVersion: Number(v), corpusEqual };
  } finally { await src.close(); await dst.close(); }
}

/** Postgres drill: fresh source and restore databases on the same server, dropped afterwards. */
export async function drillPg(produced: Ingest, tenant: string, adminUrl: string, work: string): Promise<DrillResult> {
  const id = Math.random().toString(36).slice(2, 10);
  const dbUrl = (name: string) => { const u = new URL(adminUrl); u.pathname = '/' + name; return u.toString(); };
  const [srcDb, dstDb] = [`archintel_drill_src_${id}`, `archintel_drill_dst_${id}`];
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const open: { close(): Promise<void> }[] = []; // closed before the drop, so no pool sees its connection killed
  try {
    await step('create', async () => { for (const d of [srcDb, dstDb]) await admin.query(`CREATE DATABASE ${d}`); });
    await step('migrate', () => migratePg(dbUrl(srcDb)));
    const src = await PgLedger.connect(dbUrl(srcDb));
    open.push(src);
    await step('write', () => src.write(tenant, produced.corpus, runRecord(produced)));
    const file = join(work, 'ledger.dump');
    const [bytes, backupMs] = await step('dump', () => time(() => backupPg(dbUrl(srcDb), file)));
    const [, restoreMs] = await step('restore', () => time(() => restorePg(file, dbUrl(dstDb))));
    const dst = await PgLedger.connect(dbUrl(dstDb));
    const c = new pg.Client({ connectionString: dbUrl(dstDb) });
    open.push(dst, { close: () => c.end() });
    await step('connect to the restored database', () => c.connect());
    const [corpusEqual, verifyMs] = await step('verify the corpus', () => time(() => sameLedger(src, dst, tenant, produced)));
    const v = await step('read the schema version', async () => (await c.query(`SELECT value FROM archintel_meta WHERE key = 'schema_version'`)).rows[0].value);
    const forced = await step('read row-level security', async () => (await c.query(`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY($1) AND relkind = 'r' AND relforcerowsecurity`, [TABLES.map((t) => t.name)])).rows[0].n);
    return { backupMs, restoreMs, verifyMs, bytes, schemaVersion: Number(v), corpusEqual, rowSecurityForced: forced === TABLES.length };
  } finally {
    for (const o of open) await o.close().catch(() => undefined);
    await step('drop', async () => { for (const d of [srcDb, dstDb]) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); });
    await admin.end();
  }
}

async function main(argv: string[]) {
  const [cmd, ...rest] = argv;
  if (cmd === 'backup-local') return console.log(`${backupLocal(rest[0], rest[1])} bytes`);
  if (cmd === 'restore-local') return restoreLocal(rest[0], rest[1]);
  if (cmd === 'backup-pg') return console.log(`${backupPg(rest[0], rest[1])} bytes`);
  if (cmd === 'restore-pg') return restorePg(rest[0], rest[1]);
  if (cmd === 'drill') {
    const { values: v } = parseArgs({ args: rest, options: { pg: { type: 'string' }, report: { type: 'string', default: 'build/restore-drill.json' } } });
    const { ingestFixture } = await import('../src/demo.ts');
    const run = await ingestFixture();
    try {
      const work = mkdtempSync(join(tmpdir(), 'archintel-drill-'));
      const report = {
        measuredAt: new Date().toISOString(),
        environment: 'developer laptop under load, synthetic fixture: drill evidence, not a production measurement',
        targets: { rpoHours: 24, rtoHours: 4, note: 'RPO is set by the nightly backup schedule; the drill measures time to restore and verify (RTO).' },
        local: await drillLocal(run.produced, run.tenant, join(work, 'local')),
        postgres: v.pg ? await drillPg(run.produced, run.tenant, v.pg, mkdtempSync(join(work, 'pg-'))) : 'not run (pass --pg <superuser-url>)',
      };
      rmSync(work, { recursive: true, force: true });
      mkdirSync(dirname(resolve(v.report!)), { recursive: true });
      writeFileSync(v.report!, JSON.stringify(report, null, 2) + '\n');
      console.log(JSON.stringify(report, null, 2));
    } finally { await run.cleanup(); }
    return;
  }
  console.error('usage: node scripts/backup.ts backup-local|restore-local|backup-pg|restore-pg|drill …');
  process.exitCode = 2;
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) await main(process.argv.slice(2));
