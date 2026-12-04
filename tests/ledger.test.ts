// Feature 002: ledger contract (both implementations) and tenant isolation. Spec SC-001..SC-004.
// PostgreSQL runs when ARCHINTEL_PG_URL (a superuser URL for a scratch database) is set; in CI it
// must be set, so the server-mode suite never silently skips there.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { LEGACY_LIMITATIONS, loadIngest, runRecord, type Ledger } from '../src/ledger/port.ts';
import { migratePg, pgDDL, PgLedger } from '../src/ledger/pg.ts';
import { TABLES } from '../src/ledger/schema.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { Corpus } from '../src/model.ts';
import { reviewPacket } from '../src/packet.ts';
import { AuditLog, SYSTEM_PARTITION } from '../src/policy/audit.ts';
import { PublicError } from '../src/util.ts';
import { runWorker } from '../src/worker/worker.ts';
import { setup, snapshot } from './worker-helpers.ts';

const PG = process.env.ARCHINTEL_PG_URL;
if (process.env.CI && !PG) throw new Error('ARCHINTEL_PG_URL must be set in CI: the server-mode ledger suite may not skip');

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

const packet = async (corpus: Corpus, who = 'reviewer') =>
  (await reviewPacket({ ingest: { ...run.produced, corpus }, authority: run.authority, principal: run.authority.principal(who) })).files;
const uniq = () => randomBytes(4).toString('hex');

/** Contract every Ledger implementation must meet. `rawUpdate` tries to change stored evidence directly. */
function contract(name: string, open: () => Promise<Ledger>, rawUpdate: (tenant: string, sql: string) => Promise<unknown>) {
  describe(`ledger contract: ${name}`, () => {
    let L: Ledger;
    before(async () => { L = await open(); });
    after(async () => { await L.close(); });

    test('round trip equals what ingestion produced, and the packet is byte-identical (SC-001)', async () => {
      const t = `rt-${uniq()}`;
      await L.write(t, run.produced.corpus, runRecord(run.produced));
      const back = await L.corpus(t);
      assert.deepEqual(back, run.produced.corpus);
      assert.deepEqual(await packet(back), await packet(run.produced.corpus));
      const ing = await loadIngest(L, t);
      assert.deepEqual(ing.scenario, run.produced.scenario);
      assert.equal(ing.baselineCommit, run.produced.baselineCommit);
    });

    test('corpus reads share repeated values and keep every span locator exact, derived or not (#95)', async () => {
      const t = `share-${uniq()}`;
      const c = structuredClone(run.produced.corpus);
      const [s0, s1] = c.spans;
      const rev = c.revisions.find((r) => r.id === s0.revisionId)!;
      // A locator equal to its revision's, and one that does not start with it, round-trip unchanged.
      c.spans.push({ ...s0, id: 'span_whole', sourceLocator: rev.sourceLocator }, { ...s1, id: 'span_other', sourceLocator: 'resolver:elsewhere#L1' });
      await L.write(t, c, runRecord(run.produced));
      const back = await L.corpus(t);
      assert.deepEqual(back, c);
      const [a, b] = back.claims.filter((k) => k.premises.length === 0);
      assert.equal(a.premises, b.premises); // one shared, frozen value
      assert.ok(Object.isFrozen(a.premises));
    });

    test('run limitations keep their scope through the ledger; plain-string ones from before scoping are withheld (#76)', async () => {
      const page99 = run.produced.corpus.items.find((i) => i.nativeId === '99')!.id;
      const scoped = { ...run.produced, limitations: [{ text: 'resolver:wiki-a/99/1: hidden detail', about: page99 }, { text: 'Run-wide note' }] };
      const t = `lim-${uniq()}`;
      await L.write(t, scoped.corpus, runRecord(scoped));
      const back = await loadIngest(L, t);
      assert.deepEqual(back.limitations, scoped.limitations);
      const lims = async (who: string) => JSON.parse((await reviewPacket({ ingest: back, authority: run.authority, principal: run.authority.principal(who) })).files['limitations.json']).limitations;
      assert.ok(!(await lims('reviewer')).some((l: string) => /hidden detail/.test(l)) && (await lims('reviewer')).includes('Run-wide note'));
      assert.ok((await lims('sre')).some((l: string) => /hidden detail/.test(l)));

      const legacy = `legacy-${uniq()}`;
      await L.write(legacy, run.produced.corpus, { ...runRecord(run.produced), limitations: ['shop/a.bin@abc is not UTF-8 text and was not read', 'x'] as never });
      const old = await loadIngest(L, legacy);
      assert.deepEqual(old.limitations, [{ text: LEGACY_LIMITATIONS }]);
      assert.deepEqual((await reviewPacket({ ingest: old, authority: run.authority, principal: run.authority.principal('sre') })).packet.limitations.filter((l) => /a\.bin|^x$|withheld/.test(l)), [LEGACY_LIMITATIONS]);
    });

    test('writing the same batch twice changes zero rows (T01, FR-003)', async () => {
      const t = `idem-${uniq()}`;
      const first = await L.write(t, run.produced.corpus, runRecord(run.produced));
      const second = await L.write(t, run.produced.corpus, runRecord(run.produced));
      assert.ok(first.inserted > 0);
      assert.equal(second.inserted, 0);
      assert.deepEqual(await L.corpus(t), run.produced.corpus);
    });

    test('stored revisions, spans and claims cannot be changed or deleted (FR-002)', async () => {
      const t = `imm-${uniq()}`;
      await L.write(t, run.produced.corpus, runRecord(run.produced));
      await assert.rejects(rawUpdate(t, `UPDATE revision SET body_digest = 'sha256:forged'`));
      await assert.rejects(rawUpdate(t, `UPDATE span SET quote_digest = 'sha256:forged'`));
      await assert.rejects(rawUpdate(t, `UPDATE claim SET kind = 'observed'`));
      await assert.rejects(rawUpdate(t, `DELETE FROM span`));
      assert.deepEqual(await L.corpus(t), run.produced.corpus);
    });

    test('ungrounded claims and dangling references are refused (FR-006)', async () => {
      const t = `val-${uniq()}`;
      const k = run.produced.corpus.claims[0];
      const bad = (claims: Corpus['claims']) => ({ ...run.produced.corpus, claims });
      for (const c of [bad([{ ...k, evidence: [], premises: [] }]), bad([{ ...k, evidence: ['span_missing'] }]), bad([{ ...k, premises: ['k_missing'] }])]) {
        await assert.rejects(L.write(t, c, runRecord(run.produced)), (e: unknown) => e instanceof PublicError && e.code === 'LEDGER_INVALID');
      }
      assert.equal(await L.run(t), null, 'nothing was stored');
    });

    test('claim lineage returns spans, premises and the transform version (US3)', async () => {
      const t = `lin-${uniq()}`;
      await L.write(t, run.produced.corpus, runRecord(run.produced));
      const inferred = run.produced.corpus.claims.find((k) => k.premises.length)!;
      const lin = await L.lineage(t, inferred.id);
      assert.deepEqual(lin.premises, [...inferred.premises].sort());
      assert.deepEqual(lin.spans, [...inferred.evidence].sort());
      assert.deepEqual(lin.transforms, [inferred.createdBy]);
    });

    test('snapshots keep their revisions when later data arrives (US3)', async () => {
      const t = `snap-${uniq()}`;
      await L.write(t, run.produced.corpus, runRecord(run.produced));
      const before = (await L.corpus(t)).snapshots;
      const rev = run.produced.corpus.revisions[0];
      const later = { ...run.produced.corpus, revisions: [{ ...rev, id: 'rev_later', nativeRevision: 'later' }], spans: [], claims: [], snapshots: [] };
      await L.write(t, later, { ...runRecord(run.produced), id: 'run_later' });
      assert.deepEqual((await L.corpus(t)).snapshots, before);
    });

    // Feature 003: a worker page commits rows, lineage, heads and job state in one transaction.
    const page81 = () => {
      const item = { ...run.produced.corpus.items.find((i) => i.nativeId === '81')!, currentRevision: null };
      const revs = run.produced.corpus.revisions.filter((r) => r.itemId === item.id);
      const [v6, v7] = ['6', '7'].map((n) => revs.find((r) => r.nativeRevision === n)!);
      return { item, v6, v7, corpus: { items: [item], revisions: [v6, v7], spans: [], claims: [], entities: [], snapshots: [] } as Corpus };
    };
    const job = (cursor: string) => ({ table: 'job' as const, rec: { id: 'job_1', scope: 'wiki-a', phase: 'backfill', state: 'running', watermark: 'w1', cursor, attempts: 1, reasons: [] } });

    test('a page commit stores rows, lineage, head and job state together; a failing page leaves nothing (T01, FR-002)', async () => {
      const t = `page-${uniq()}`;
      const { item, v7, corpus } = page81();
      await L.commit(t, corpus, { runId: 'job_1', heads: [{ itemId: item.id, currentRevision: v7.id, lifecycle: 'active' }], state: [job('c1')] });
      const after1 = await L.corpus(t);
      assert.equal(after1.items[0].currentRevision, v7.id);
      assert.equal((await L.state(t, 'job'))[0].cursor, 'c1');
      // Fails after its rows and head move were staged: nothing of it may remain.
      const more = { ...corpus, items: [{ ...item, id: 'item_new', nativeId: 'new' }] };
      await assert.rejects(L.commit(t, more, { runId: 'job_1', heads: [{ itemId: item.id, lifecycle: 'hidden' }], state: [job('c2'), { table: 'nope' as never, rec: {} }] }));
      assert.deepEqual(await L.corpus(t), after1);
      assert.equal((await L.state(t, 'job'))[0].cursor, 'c1');
      // Job state is updated in place (mutable fields only).
      await L.commit(t, { ...corpus, items: [], revisions: [] }, { runId: 'job_1', heads: [], state: [job('c3')] });
      assert.deepEqual((await L.state(t, 'job')).map((j) => j.cursor), ['c3']);
    });

    test('a stale older revision never replaces a newer head; hiding keeps the head (T01)', async () => {
      const t = `head-${uniq()}`;
      const { item, v6, v7, corpus } = page81();
      await L.commit(t, corpus, { runId: 'r', heads: [{ itemId: item.id, currentRevision: v7.id, lifecycle: 'active' }], state: [] });
      await L.commit(t, corpus, { runId: 'r', heads: [{ itemId: item.id, currentRevision: v6.id, lifecycle: 'active' }], state: [] });
      assert.equal((await L.corpus(t)).items[0].currentRevision, v7.id);
      await L.commit(t, corpus, { runId: 'r', heads: [{ itemId: item.id, lifecycle: 'hidden' }], state: [] });
      assert.deepEqual([(await L.corpus(t)).items[0].lifecycle, (await L.corpus(t)).items[0].currentRevision], ['hidden', v7.id]);
    });

    test('a worker run through this ledger leaves the same ledger as through the local one (T01)', async () => {
      const t = `wrk-${uniq()}`;
      const { o, L: ref } = setup();
      await runWorker(o);
      await runWorker({ ...setup().o, ledger: L, tenant: t });
      assert.deepEqual(await snapshot(L, t), await snapshot(ref));
      await ref.close();
    });

    test('a purged revision is unservable and its snapshot is marked redacted since capture (US3)', async () => {
      const t = `purge-${uniq()}`;
      await L.write(t, run.produced.corpus, runRecord(run.produced));
      const snap = run.produced.corpus.snapshots.find((s) => s.revisionIds.length > 1)!;
      const victim = snap.revisionIds[0];
      await L.markPurged(t, victim, '2026-12-03T00:00:00Z');
      const c = await L.corpus(t);
      assert.ok(!c.revisions.some((r) => r.id === victim));
      assert.ok(!c.spans.some((s) => s.revisionId === victim));
      const after = c.snapshots.find((s) => s.id === snap.id)!;
      assert.equal(after.redactedSinceCapture, true);
      assert.ok(!after.revisionIds.includes(victim));
    });

    test('audit events round-trip typed, stay per tenant and cannot be changed or deleted (feature 005 FR-006)', async () => {
      const [t, other] = [`aud-${uniq()}`, `aud-${uniq()}`];
      const log = new AuditLog('test-key', t, `req-${uniq()}`);
      log.record({ operation: 'decide', principal: run.authority.principal('reviewer'), item: 'wiki-a|81|7', purpose: 'export', gate: 'allow', epoch: 1 });
      log.record({ operation: 'review', gate: 'pass', ms: 12, versions: { parser: '1' } });
      await L.appendAudit(t, log.events);
      assert.deepEqual(await L.audit(t), log.events);
      assert.deepEqual(await L.audit(other), []);
      await assert.rejects(rawUpdate(t, `UPDATE audit_event SET gate = 'deny'`));
      await assert.rejects(rawUpdate(t, `DELETE FROM audit_event`));
      assert.deepEqual(await L.audit(t), log.events);
    });

    test('rejected tokens go to a partition no tenant can be named, which holds audit events only (#28)', async () => {
      const before = (await L.audit(SYSTEM_PARTITION)).length;
      const log = new AuditLog('test-key', SYSTEM_PARTITION, `req-${uniq()}`);
      log.record({ operation: 'authenticate', gate: 'fail', errorClass: 'TOKEN_SIGNATURE', ms: 1 });
      await L.appendAudit(SYSTEM_PARTITION, log.events);
      assert.deepEqual((await L.audit(SYSTEM_PARTITION)).slice(before), log.events);
      const badTenant = (e: unknown) => e instanceof PublicError && e.code === 'BAD_TENANT';
      await assert.rejects(L.write(SYSTEM_PARTITION, run.produced.corpus, runRecord(run.produced)), badTenant);
      await assert.rejects(L.corpus(SYSTEM_PARTITION), badTenant);
      await assert.rejects(L.run(SYSTEM_PARTITION), badTenant);
    });
  });
}

// ---------- LocalLedger ----------
const localDir = () => mkdtempSync(join(tmpdir(), 'archintel-ledger-'));
const sharedLocal = localDir();
contract('local (node:sqlite)', async () => new LocalLedger(sharedLocal), async (tenant, sql) => {
  const L = new LocalLedger(sharedLocal);
  try { L.db(tenant).exec(sql); } finally { await L.close(); }
});

describe('local ledger isolation', () => {
  test('data survives close and reopen (restart)', async () => {
    const dir = localDir();
    const a = new LocalLedger(dir);
    await a.write('t1', run.produced.corpus, runRecord(run.produced));
    await a.close();
    const b = new LocalLedger(dir);
    try { assert.deepEqual(await b.corpus('t1'), run.produced.corpus); } finally { await b.close(); }
  });

  test('tenants with colliding native IDs are separate; a tenant name cannot escape the data directory (US2)', async () => {
    const L = new LocalLedger(localDir());
    try {
      await L.write('t1', run.produced.corpus, runRecord(run.produced));
      const other = { ...run.produced.corpus, entities: run.produced.corpus.entities.map((e) => ({ ...e, name: `${e.name} (t2)` })) };
      await L.write('t2', other, runRecord(run.produced));
      assert.deepEqual(await L.corpus('t1'), run.produced.corpus);
      for (const bad of ['../t1', 'T1', '', 'a/b']) {
        await assert.rejects(L.corpus(bad), (e: unknown) => e instanceof PublicError && e.code === 'BAD_TENANT');
      }
    } finally { await L.close(); }
  });
});

describe('local ledger migrations', () => {
  test('a ledger written by a newer schema version is refused, not misread (FR-008)', async () => {
    const dir = localDir();
    const a = new LocalLedger(dir);
    a.db('t1').exec(`UPDATE meta SET value = '99' WHERE key = 'schema_version'`);
    await a.close();
    const b = new LocalLedger(dir);
    await assert.rejects(b.corpus('t1'), (e: unknown) => e instanceof PublicError && e.code === 'LEDGER_VERSION');
    await b.close();
  });

  test('a version 1 ledger gains span.text on open and keeps its rows (#84)', async () => {
    const dir = localDir();
    const a = new LocalLedger(dir);
    const db = a.db('t1');
    // Rebuild the span table as version 1 wrote it: no text column.
    db.exec(`DROP TRIGGER span_immutable; DROP TRIGGER span_nodelete; DROP TABLE span;
      CREATE TABLE span (tenant TEXT NOT NULL, id TEXT, revision_id TEXT, selector TEXT, quote_digest TEXT, source_locator TEXT, PRIMARY KEY (tenant, id));
      INSERT INTO span VALUES ('t1', 'span_old', 'rev_x', '{}', 'sha256:x', 'resolver:x');
      UPDATE meta SET value = '1' WHERE key = 'schema_version';`);
    await a.close();
    const b = new LocalLedger(dir);
    try {
      assert.deepEqual(await b.state('t1', 'span'), [{ id: 'span_old', revisionId: 'rev_x', selector: {}, quoteDigest: 'sha256:x', sourceLocator: 'resolver:x' }]);
      assert.throws(() => b.db('t1').exec(`UPDATE span SET text = 'x'`), /immutable/);
    } finally { await b.close(); }
  });
});

// ---------- PgLedger ----------
describe('postgres ledger', { skip: !PG && 'ARCHINTEL_PG_URL not set' }, () => {
  const APP_USER = 'archintel_test_app';
  const APP_PASS = 'test-only-password';
  let appUrl = '';
  let admin: pg.Client;

  before(async () => {
    await migratePg(PG!);
    admin = new pg.Client({ connectionString: PG });
    await admin.connect();
    await admin.query(`DO $$ BEGIN CREATE ROLE ${APP_USER} LOGIN PASSWORD '${APP_PASS}' IN ROLE archintel_app; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    const u = new URL(PG!);
    u.username = APP_USER;
    u.password = APP_PASS;
    appUrl = u.toString();
  });
  after(async () => { await admin?.end(); });

  const asApp = async <T>(fn: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: appUrl });
    await c.connect();
    try { return await fn(c); } finally { await c.end(); }
  };

  contract('postgres (row-level security)', () => PgLedger.connect(appUrl), (tenant, sql) => asApp(async (c) => {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant', $1, true)`, [tenant]);
    try { await c.query(sql); } finally { await c.query('ROLLBACK'); }
  }));

  test('migration upgrades a version 1 ledger: span.text is added, old rows read back, the ledger keeps working (#84)', async () => {
    const name = `archintel_v1_${uniq()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = (user?: string) => { const u = new URL(PG!); u.pathname = `/${name}`; if (user) { u.username = user; u.password = APP_PASS; } return u.toString(); };
    const old = new pg.Client({ connectionString: url() });
    await old.connect();
    try {
      // The schema version 1 wrote: the same DDL, with no span.text column.
      const v1 = TABLES.map((t) => (t.name === 'span' ? { ...t, fields: t.fields.filter((f) => f !== 'text'), optional: undefined } : t));
      for (const s of [...v1.flatMap(pgDDL), 'CREATE TABLE archintel_meta (key TEXT PRIMARY KEY, value TEXT)', `INSERT INTO archintel_meta VALUES ('schema_version', '1')`]) await old.query(s);
      await old.query(`INSERT INTO span (tenant, id, revision_id, selector, quote_digest, source_locator) VALUES ('t1', 'span_old', 'rev_x', '{}', 'sha256:x', 'resolver:x')`);
      await migratePg(url());
      assert.equal((await old.query(`SELECT value FROM archintel_meta WHERE key = 'schema_version'`)).rows[0].value, '2');
      const L = await PgLedger.connect(url(APP_USER));
      try {
        assert.deepEqual(await L.state('t1', 'span'), [{ id: 'span_old', revisionId: 'rev_x', selector: {}, quoteDigest: 'sha256:x', sourceLocator: 'resolver:x' }]);
        await L.write('t2', run.produced.corpus, runRecord(run.produced));
        assert.deepEqual(await L.corpus('t2'), run.produced.corpus);
      } finally { await L.close(); }
    } finally {
      await old.end();
      await admin.query(`DROP DATABASE ${name}`);
    }
  });

  test('re-running an unchanged migration takes no table locks, so it cannot deadlock a live writer', async () => {
    await asApp(async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant', $1, true)`, [`mig-${uniq()}`]);
      await c.query('LOCK TABLE item IN ROW EXCLUSIVE MODE'); // what an open ingest transaction holds
      try {
        const done = migratePg(PG!).then(() => 'migrated');
        assert.equal(await Promise.race([done, new Promise((r) => setTimeout(r, 5000, 'blocked'))]), 'migrated');
      } finally { await c.query('ROLLBACK'); }
    });
  });

  test('tenants with colliding IDs: each sees exactly its own world (US2, T07)', async () => {
    const L = await PgLedger.connect(appUrl);
    try {
      const [a, b] = [`iso-a-${uniq()}`, `iso-b-${uniq()}`];
      await L.write(a, run.produced.corpus, runRecord(run.produced));
      const other = { ...run.produced.corpus, entities: run.produced.corpus.entities.map((e) => ({ ...e, name: `${e.name} (other)` })) };
      await L.write(b, other, runRecord(run.produced));
      assert.deepEqual(await L.corpus(a), run.produced.corpus);
      assert.deepEqual((await L.corpus(b)).entities, other.entities);
    } finally { await L.close(); }
  });

  test('bypass attempts by the application role return nothing or are refused (SC-004)', async () => {
    const t = `byp-${uniq()}`;
    const L = await PgLedger.connect(appUrl);
    try { await L.write(t, run.produced.corpus, runRecord(run.produced)); } finally { await L.close(); }
    await asApp(async (c) => {
      // No tenant context: row-level security shows zero rows.
      assert.equal((await c.query('SELECT count(*)::int AS n FROM claim')).rows[0].n, 0);
      // Another tenant's context: zero rows of this tenant.
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant', 'someone-else', true)`);
      assert.equal((await c.query('SELECT count(*)::int AS n FROM claim WHERE tenant = $1', [t])).rows[0].n, 0);
      // Writing into another tenant is refused by the policy's WITH CHECK.
      await assert.rejects(c.query(`INSERT INTO entity (tenant, id, type, name) VALUES ($1, 'x', 'x', 'x')`, [t]));
      await c.query('ROLLBACK');
      // Becoming the owner, disabling RLS or reading the catalog of grants does not open a path.
      await assert.rejects(c.query('SET ROLE postgres'));
      await assert.rejects(c.query('ALTER TABLE claim DISABLE ROW LEVEL SECURITY'));
      const r = (await c.query(`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`)).rows[0];
      assert.deepEqual(r, { rolbypassrls: false, rolsuper: false });
    });
  });

  test('every ledger table, including ones added later such as audit_event, has forced row-level security', async () => {
    const names = TABLES.map((t) => t.name);
    assert.ok(names.includes('audit_event'));
    const rows = (await admin.query(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) AND relkind = 'r' AND relnamespace = current_schema()::regnamespace ORDER BY relname`, [names])).rows;
    assert.deepEqual(rows, [...names].sort().map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));
  });
});
