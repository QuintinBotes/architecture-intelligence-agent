// Shared setup for the feature 004 tests: each case runs on the local ledger and, when
// ARCHINTEL_PG_URL is set, on PostgreSQL with separate application and purge logins.
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { Ledger } from '../src/ledger/port.ts';
import { migratePg, PgLedger } from '../src/ledger/pg.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { tombstoneOf, appendTombstones } from '../src/ledger/tombstone.ts';
import { EMPTY } from '../src/purge/purge.ts';

export const PG = process.env.ARCHINTEL_PG_URL;
if (process.env.CI && !PG) throw new Error('ARCHINTEL_PG_URL must be set in CI: the server-mode suite may not skip');
export const uniq = () => randomBytes(4).toString('hex');
export const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-purge-'));

/** `app` is the query and worker identity; `purge` the only one that may delete. Locally both are the same file. */
export interface Ledgers { app: Ledger; purge: Ledger; close(): Promise<void> }

async function login(admin: pg.Client, user: string, role: string): Promise<string> {
  await admin.query('BEGIN');
  await admin.query(`SELECT pg_advisory_xact_lock(hashtext('archintel_migrate'))`);
  await admin.query(`DO $$ BEGIN CREATE ROLE ${user} LOGIN PASSWORD 'test-only-password' IN ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
  await admin.query('COMMIT');
  const u = new URL(PG!);
  u.username = user;
  u.password = 'test-only-password';
  return u.toString();
}

export const pgUrls = async () => {
  await migratePg(PG!);
  const admin = new pg.Client({ connectionString: PG });
  await admin.connect();
  try { return { app: await login(admin, 'archintel_test_app4', 'archintel_app'), purge: await login(admin, 'archintel_test_purge', 'archintel_purge') }; } finally { await admin.end(); }
};

export const LEDGERS: { name: string; skip: string | false; open(): Promise<Ledgers> }[] = [
  { name: 'local', skip: false, open: async () => { const L = new LocalLedger(join(tmp(), 'ledger')); return { app: L, purge: L, close: () => L.close() }; } },
  { name: 'postgres', skip: !PG && 'ARCHINTEL_PG_URL not set', open: async () => {
    const urls = await pgUrls();
    const [app, purge] = [await PgLedger.connect(urls.app), await PgLedger.connect(urls.purge)];
    return { app, purge, close: async () => { await app.close(); await purge.close(); } };
  } },
];

/** What the worker does on an authoritative delete: log the tombstone, then hide and record it in one commit. */
export async function deleteItem(L: Ledger, tenant: string, itemId: string, eventAt: string, log?: string) {
  const t = tombstoneOf(itemId, eventAt, '2026-12-03T00:00:00Z', 2);
  if (log) appendTombstones(log, tenant, [t]);
  await L.commit(tenant, EMPTY, { runId: 'test', heads: [{ itemId, lifecycle: 'deleted' }], state: [{ table: 'tombstone', rec: { ...t } }] });
  return t;
}

/** Every row of every ledger table for a tenant, as JSON text: what an operator inspecting the stores would see. */
export async function dump(L: Ledger, tenant: string, tables: string[]): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(tables.map(async (t) => [t, JSON.stringify(await L.state(tenant, t))])));
}
