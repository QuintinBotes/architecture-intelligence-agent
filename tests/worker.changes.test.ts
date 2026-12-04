// Feature 003 US2 (T03, R1, R3): edits, renames, moves, deletes and reconciliation without false retirement.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FixtureConnector } from '../src/connectors/fixture.ts';
import type { ItemRef } from '../src/connectors/port.ts';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { hid } from '../src/util.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { item, md, page, setup, T } from './worker-helpers.ts';

const LATER = '2026-12-02T00:00:00Z';

test('an edit stores a new revision, moves the head and recomputes derived claims from it', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  fx.add('wiki-a', { op: 'upsert', at: LATER, ref: page('81', 8, LATER) }, () => md('ADR-7 Settlement is requested asynchronously',
    'In production, checkout publishes SettlementRequested asynchronously.\nLedger consumes SettlementRequested.'));
  await runJob(o, 'incremental');
  const c = await L.corpus(T);
  const v8 = c.revisions.find((r) => r.nativeRevision === '8')!;
  assert.equal((await item(L, '81')).currentRevision, v8.id);
  const spans = new Set(c.spans.filter((s) => s.revisionId === v8.id).map((s) => s.id));
  const declared = c.claims.filter((k) => k.evidence.some((e) => spans.has(e)));
  const derived = c.claims.find((k) => k.predicate === 'interacts' && k.premises.every((p) => declared.some((d) => d.id === p)));
  assert.ok(derived, 'the event-hop interaction is derived from the new revision');
  assert.equal(derived.object, 'unresolved:Ledger');
  assert.ok(c.revisions.some((r) => r.nativeRevision === '7'), 'the previous revision stays as history');
});

test('a wiki rename keeps the page identity', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  const before = await item(L, '81');
  fx.add('wiki-a', { op: 'rename', at: LATER, ref: page('81', 8, LATER), from: page('81', 7, '2026-10-15T09:00:00Z') }, () => md('ADR-7 Settlement requests', 'Checkout calls settlement synchronously.'));
  await runJob(o, 'incremental');
  const after = await item(L, '81');
  assert.equal(after.id, before.id);
  assert.equal(after.lifecycle, 'active');
  assert.equal((await L.corpus(T)).revisions.find((r) => r.id === after.currentRevision)!.title, 'ADR-7 Settlement requests');
});

test('a Git rename is a link for review; the old path is not retired', async () => {
  const { o, L, fx } = setup({ scope: 'git-a' });
  await runWorker(o);
  const old = await item(L, 'shop:checkout/pay.py');
  const ref = (path: string, revision: string, authoredAt: string): ItemRef => ({ instance: 'git-a', nativeId: `shop:${path}`, kind: 'file', parent: 'repo:shop', revision, authoredAt });
  const bytes = readFileSync(join(fixturePath('checkout'), 'repo/A/checkout/pay.py'));
  fx.add('git-a', { op: 'rename', at: LATER, ref: ref('checkout/payment.py', 'c0ffee', LATER), from: ref('checkout/pay.py', 'c0ffee', LATER) }, () => bytes);
  await runJob(o, 'incremental');
  const moved = await item(L, 'shop:checkout/payment.py');
  assert.notEqual(moved.id, old.id, 'Git paths are revision-local: no shared identity');
  assert.equal(moved.lifecycle, 'active');
  assert.deepEqual(await item(L, 'shop:checkout/pay.py'), old, 'no false retirement');
  const link = (await L.corpus(T)).claims.find((k) => k.predicate === 'renamed-from')!;
  assert.deepEqual([link.kind, link.subject, link.object, link.attrs.review], ['proposed', moved.id, old.id, 'pending']);
});

test('a move across scopes gets a fresh permission decision under its new scope, never the old grant (feature 004)', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  const authority = new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
  const sees81 = async (who: string) => (await authorizedView(await L.corpus(T), authority.principal(who), new PolicyBroker(authority), ['retrieve']))
    .revisions.some((r) => r.itemId === hid('item', 'wiki-a', '81'));
  assert.ok(await sees81('reviewer'));
  fx.add('wiki-a', { op: 'rename', at: LATER, ref: page('81', 8, LATER, 'space-SRE'), from: page('81', 7, '2026-10-15T09:00:00Z') }, () => md('ADR-7', 'Checkout calls settlement synchronously.'));
  await runJob(o, 'incremental');
  assert.deepEqual([(await item(L, '81')).lifecycle, (await item(L, '81')).parents], ['active', ['space-SRE']]);
  // History moves with the page: no revision of it is served under the old space's grant.
  assert.equal(await sees81('reviewer'), false);
  assert.equal(await sees81('sre'), true);
  assert.ok(authority.calls.some((c) => c.ref.nativeId === '81' && c.ref.scope === 'space-SRE'));
  // A stale event from the old space never moves the scope back.
  fx.add('wiki-a', { op: 'upsert', at: '2026-12-03T00:00:00Z', ref: page('81', 7, '2026-10-15T09:00:00Z') }, () => md('ADR-7', 'Old.'));
  await runJob(o, 'incremental');
  assert.deepEqual((await item(L, '81')).parents, ['space-SRE']);
  assert.deepEqual((await L.state(T, 'coverage')).map((c) => c.state), ['complete']);
});

test('an authoritative delete marks the item deleted; its evidence stays for history', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  fx.add('wiki-a', { op: 'delete', at: LATER, ref: page('99', 1, '2026-11-10T09:00:00Z', 'space-SRE') });
  await runJob(o, 'incremental');
  const gone = await item(L, '99');
  assert.equal(gone.lifecycle, 'deleted');
  assert.ok((await L.corpus(T)).revisions.some((r) => r.id === gone.currentRevision));
});

/** The fixture without page 99, as a source that no longer lists it. */
function without99() {
  const dir = join(mkdtempSync(join(tmpdir(), 'archintel-fx-')), 'checkout');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, 'wiki/manifest.json'), 'utf8'));
  m.pages = m.pages.filter((p: { id: string }) => p.id !== '99');
  writeFileSync(join(dir, 'wiki/manifest.json'), JSON.stringify(m));
  return { dir, m };
}

test('reconcile: an item missing from a complete scan is hidden pending confirmation, not deleted', async () => {
  const { o, L, work } = setup();
  await runWorker(o);
  await runJob({ ...o, connector: FixtureConnector.fromFixture(without99().dir, join(work, 'b')) }, 'reconcile');
  assert.equal((await item(L, '99')).lifecycle, 'hidden');
  assert.equal((await item(L, '81')).lifecycle, 'active');
  const q = await L.state(T, 'quarantine');
  assert.deepEqual(q.map((x) => [x.itemId, x.errorClass]), [[(await item(L, '99')).id, 'missing']]);
  assert.deepEqual((await L.state(T, 'coverage')).map((c) => c.state), ['complete']);
});

test('reconcile: a partial scan never hides or deletes anything (no inferred absence)', async () => {
  const { o, L, work } = setup();
  await runWorker(o);
  const { dir, m } = without99();
  writeFileSync(join(dir, 'wiki/manifest.json'), JSON.stringify({ ...m, complete: false }));
  await runJob({ ...o, connector: FixtureConnector.fromFixture(dir, join(work, 'b')) }, 'reconcile');
  assert.equal((await item(L, '99')).lifecycle, 'active');
  assert.deepEqual((await L.state(T, 'coverage')).map((c) => [c.state, c.reason]), [['partial', 'truncated']]);
});
