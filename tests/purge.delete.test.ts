// Feature 004 US2 (T12, R7, R9): an authoritative delete hides at once and tombstones without private
// text; the purge job removes every derived row through lineage and the inventory finds nothing left.
// 403 hides without a tombstone; shared evidence keeps only claims whose premises all survive; audit
// events expire; a tombstoned item is never re-ingested unless the source shows a newer revision.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { runRecord } from '../src/ledger/port.ts';
import { TABLES } from '../src/ledger/schema.ts';
import type { Claim } from '../src/model.ts';
import { AuditLog } from '../src/policy/audit.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { EMPTY, purge } from '../src/purge/purge.ts';
import { readTombstones } from '../src/ledger/tombstone.ts';
import { hid } from '../src/util.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { deleteItem, dump, LEDGERS, PG, pgUrls, tmp, uniq, type Ledgers } from './purge-helpers.ts';
import { md, page, setup } from './worker-helpers.ts';

const PRIVATE = /reconciler|team-finance|incident/i; // text that exists only on the restricted page 99
const ITEM99 = hid('item', 'wiki-a', '99');
const NOW = '2026-12-03T00:00:00Z';
const authority = () => new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

for (const kind of LEDGERS) {
  describe(`deletion and purge: ${kind.name}`, { skip: kind.skip }, () => {
    let ls: Ledgers;
    before(async () => { ls = await kind.open(); });
    after(() => ls.close());

    test('delete → unservable at once → purged by lineage → inventory and every store clean (T12)', async () => {
      const t = `del-${uniq()}`;
      const log = join(tmp(), 'tombstones.log');
      const { o, fx } = setup();
      const w = { ...o, ledger: ls.app, tenant: t, tombstoneLog: log, epoch: () => 7 };
      await runWorker(w);
      const before99 = await ls.app.state(t, 'revision');
      const dead = before99.filter((r) => r.itemId === ITEM99).map((r) => r.id as string);
      const deadSpans = (await ls.app.state(t, 'span')).filter((s) => dead.includes(s.revisionId as string)).map((s) => s.id as string);
      assert.ok(dead.length && deadSpans.length);

      fx.add('wiki-a', { op: 'delete', at: '2026-12-02T00:00:00Z', ref: page('99', 1, '2026-11-10T09:00:00Z', 'space-SRE') });
      await runJob(w, 'incremental');
      // Hidden synchronously, before any purge: the principal who could see it no longer can.
      const a = authority();
      const sreView = await authorizedView(await ls.app.corpus(t), a.principal('sre'), new PolicyBroker(a), ['retrieve']);
      assert.ok(!sreView.revisions.some((r) => r.itemId === ITEM99));
      // One tombstone in the ledger and in the external log, with two clocks and the epoch, and no private text.
      const [tomb] = await ls.app.state(t, 'tombstone');
      assert.deepEqual(readTombstones(log, t), [tomb]);
      assert.deepEqual([tomb.itemId, tomb.reasonClass, tomb.eventAt, tomb.epoch, typeof tomb.capturedAt], [ITEM99, 'deleted', '2026-12-02T00:00:00Z', 7, 'string']);
      assert.doesNotMatch(readFileSync(log, 'utf8'), PRIVATE);
      assert.doesNotMatch(readFileSync(log, 'utf8'), /"99"|space-SRE|title/);

      const report = await purge(ls.purge, t, { now: NOW, log });
      assert.deepEqual(report.failures, []);
      for (const s of ['item', 'revision', 'span', 'claim', 'entity', 'snapshot', 'derivation']) assert.ok(report.removed[s] > 0, `removed ${s}`);
      // An operator inspecting every store finds no trace except the tombstone and its purge record.
      const stores = await dump(ls.purge, t, TABLES.map((x) => x.name));
      for (const [name, text] of Object.entries(stores)) {
        assert.doesNotMatch(text, PRIVATE, name);
        for (const id of [...dead, ...deadSpans]) assert.ok(!text.includes(id), `${name} still holds ${id}`);
        if (!['tombstone', 'purge_job'].includes(name)) assert.ok(!text.includes(ITEM99), `${name} still holds the item`);
      }
      const [job] = await ls.purge.state(t, 'purge_job');
      assert.deepEqual([job.tombstoneId, job.state, job.verified], [tomb.id, 'done', 'clean']);
      // Idempotent: a second run removes nothing and stays clean.
      const again = await purge(ls.purge, t, { now: NOW, log });
      assert.deepEqual([sum(again.removed), again.failures], [0, []]);
    });

    test('a tombstoned item is not re-ingested from a stale event or reconcile; a newer revision is a new life', async () => {
      const t = `reing-${uniq()}`;
      const log = join(tmp(), 'tombstones.log');
      const { o, fx } = setup();
      const w = { ...o, ledger: ls.app, tenant: t, tombstoneLog: log };
      await runWorker(w);
      fx.add('wiki-a', { op: 'delete', at: '2026-12-02T00:00:00Z', ref: page('99', 1, '2026-11-10T09:00:00Z', 'space-SRE') });
      await runJob(w, 'incremental');
      await purge(ls.purge, t, { now: NOW, log });
      // The source re-delivers the deleted revision late (overlap, replayed webhook): never read again.
      fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T01:00:00Z', ref: page('99', 1, '2026-11-10T09:00:00Z', 'space-SRE') }, () => md('Old', 'Ledger-reconciler consumes Settlement.v1.'));
      await runJob(w, 'incremental');
      await runJob(w, 'reconcile');
      assert.ok(!(await ls.app.state(t, 'item')).some((i) => i.id === ITEM99));
      assert.deepEqual((await purge(ls.purge, t, { now: NOW })).failures, []);
      // A revision authored after the delete is new content and is ingested; the purge keeps it.
      fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T02:00:00Z', ref: page('99', 2, '2026-12-02T02:00:00Z', 'space-SRE') }, () => md('New runbook', 'Checkout calls settlement.'));
      await runJob(w, 'incremental');
      const report = await purge(ls.purge, t, { now: NOW });
      assert.deepEqual([sum(report.removed), report.failures], [0, []]);
      const item = (await ls.app.corpus(t)).items.find((i) => i.id === ITEM99)!;
      assert.deepEqual([item.lifecycle, item.currentRevision], ['active', hid('rev', 'wiki-a', '99', 2)]);
    });

    test('403 hides the item and invalidates it, but records no deletion tombstone', async () => {
      const t = `forbid-${uniq()}`;
      const log = join(tmp(), 'tombstones.log');
      const { o, fx } = setup();
      const w = { ...o, ledger: ls.app, tenant: t, tombstoneLog: log };
      await runWorker(w);
      fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T00:00:00Z', ref: page('99', 2, '2026-12-02T00:00:00Z', 'space-SRE') }, () => md('x', 'y'));
      fx.faults.push({ on: 'read', kind: '403', nativeId: '99' });
      await runJob(w, 'incremental');
      assert.equal((await ls.app.corpus(t)).items.find((i) => i.id === ITEM99)!.lifecycle, 'hidden');
      assert.deepEqual([await ls.app.state(t, 'tombstone'), readTombstones(log, t)], [[], []]);
      // Nothing to purge: the evidence stays for when access returns.
      assert.equal(sum((await purge(ls.purge, t, { now: NOW, log })).removed), 0);
    });

    test('a Git path removed at a commit is marked deleted but not tombstoned: its history stays in the repository', async () => {
      const t = `gitdel-${uniq()}`;
      const log = join(tmp(), 'tombstones.log');
      const { o, fx } = setup({ scope: 'git-a' });
      const w = { ...o, ledger: ls.app, tenant: t, tombstoneLog: log };
      await runWorker(w);
      const LATER = '2026-12-02T00:00:00Z';
      fx.add('git-a', { op: 'delete', at: LATER, ref: { instance: 'git-a', nativeId: 'shop:checkout/pay.py', kind: 'file', parent: 'repo:shop', revision: 'c0ffee', authoredAt: LATER } });
      await runJob(w, 'incremental');
      const id = hid('item', 'git-a', 'shop:checkout/pay.py');
      assert.equal((await ls.app.corpus(t)).items.find((i) => i.id === id)!.lifecycle, 'deleted');
      assert.deepEqual([await ls.app.state(t, 'tombstone'), readTombstones(log, t)], [[], []]);
      assert.equal(sum((await purge(ls.purge, t, { now: NOW, log })).removed), 0);
      assert.ok((await ls.app.corpus(t)).revisions.some((r) => r.itemId === id));
    });

    test('shared evidence: only claims whose every premise survives are kept; none is invented', async () => {
      const t = `shared-${uniq()}`;
      const c = run.produced.corpus;
      await ls.app.write(t, c, runRecord(run.produced));
      const spanOf = (nativeId: string) => c.spans.find((s) => c.revisions.find((r) => r.id === s.revisionId)!.itemId === hid('item', 'wiki-a', nativeId))!.id;
      const claim = (name: string, evidence: string[], premises: string[]): Claim => ({
        id: hid('k', name), kind: 'inferred', subject: 'component:checkout', predicate: 'interacts', object: 'component:settlement', state: 'target',
        env: 'source-only', validFrom: null, validTo: null, evidence, premises, limitations: [], attrs: {}, createdBy: 'test/shared1',
      });
      const A = claim('a', [spanOf('81')], []);
      const B = claim('b', [spanOf('81'), spanOf('99')], []);
      const C = claim('c', [], [A.id, B.id]);
      const D = claim('d', [], [A.id]);
      await ls.app.write(t, { ...EMPTY, claims: [A, B, C, D] }, { ...runRecord(run.produced), id: 'run-shared' });
      await deleteItem(ls.app, t, ITEM99, '2026-12-02T00:00:00Z');
      assert.deepEqual((await purge(ls.purge, t, { now: NOW })).failures, []);
      const ids = new Set((await ls.app.state(t, 'claim')).map((k) => k.id));
      assert.deepEqual([A, B, C, D].map((k) => ids.has(k.id)), [true, false, false, true]);
      assert.ok([...ids].every((id) => c.claims.some((k) => k.id === id) || [A.id, D.id].includes(id as string)), 'no claim is invented');
    });

    test('audit events are removed by the purge job once past retainUntil; younger ones stay (finding: audit retention)', async () => {
      const t = `aud-${uniq()}`;
      const old = new AuditLog('k', t, 'r-old', () => new Date('2026-01-01T00:00:00Z'));
      const young = new AuditLog('k', t, 'r-new', () => new Date('2026-12-01T00:00:00Z'));
      old.record({ operation: 'review', gate: 'pass' });
      young.record({ operation: 'review', gate: 'pass' });
      await ls.app.appendAudit(t, [...old.events, ...young.events]);
      const report = await purge(ls.purge, t, { now: NOW });
      assert.equal(report.removed.audit_event, 1);
      assert.deepEqual(await ls.app.audit(t), young.events);
    });
  });
}

describe('purge authority', () => {
  test('local: the delete guard is open only inside a purge transaction', async () => {
    const ls = await LEDGERS[0].open();
    try {
      await ls.app.write('t1', run.produced.corpus, runRecord(run.produced));
      await deleteItem(ls.app, 't1', ITEM99, '2026-12-02T00:00:00Z');
      await purge(ls.purge, 't1', { now: NOW });
      const db = (ls.app as unknown as { db(t: string): { prepare(s: string): { get(): unknown }; exec(s: string): void } }).db('t1');
      assert.equal(db.prepare(`SELECT value FROM meta WHERE key = 'allow_delete'`).get(), undefined);
      assert.throws(() => db.exec('DELETE FROM span'), /removed only by purge/);
    } finally { await ls.close(); }
  });

  test('postgres: only the purge role may delete or write purge and restore state', { skip: !PG && 'ARCHINTEL_PG_URL not set' }, async () => {
    const ls = await LEDGERS[1].open();
    const t = `role-${uniq()}`;
    try {
      await ls.app.write(t, run.produced.corpus, runRecord(run.produced));
      const span = run.produced.corpus.spans[0].id;
      await assert.rejects(ls.app.remove(t, [{ table: 'span', keys: [{ id: span }] }], []), /permission denied/);
      await assert.rejects(ls.app.commit(t, EMPTY, { runId: 'x', heads: [], state: [{ table: 'restore_fence', rec: { id: 'f', backupId: 'b', state: 'open', at: NOW } }] }), /permission denied/);
      await assert.rejects(ls.app.remove(t, [{ table: 'tombstone', keys: [{ id: 'x' }] }], []), /permission denied/);
      await assert.rejects(ls.purge.remove(t, [{ table: 'tombstone', keys: [{ id: 'x' }] }], []), /permission denied/);
      assert.deepEqual(await ls.purge.remove(t, [{ table: 'span', keys: [{ id: span }] }], []), { span: 1 });
      const app = new pg.Client({ connectionString: (await pgUrls()).app });
      await app.connect();
      try { await assert.rejects(app.query('SET ROLE archintel_purge')); } finally { await app.end(); }
    } finally { await ls.close(); }
  });
});
