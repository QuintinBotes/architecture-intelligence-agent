// Feature 008 (T01, T03, T07, T09, T12; R1, R7, R9): the Confluence Cloud connector against
// synthetic recorded-shape v2 responses from a local server. No real Atlassian site, no real
// token. Live behavior stays BLOCKED until the approved test space exists (#8).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { authorizedView, sourceRef } from '../src/authz.ts';
import { ConfluenceAuthority, ConfluenceConnector, oauthToken, type ConfluenceConfig } from '../src/connectors/confluence.ts';
import { SourceError } from '../src/connectors/port.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { Purpose } from '../src/model.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { principalOf } from '../src/policy/identity.ts';
import { sha256 } from '../src/util.ts';
import { runJob, runWorker, type WorkerOptions } from '../src/worker/worker.ts';
import type { Ingest } from '../src/ingest.ts';
import { authorized, type WorkflowContext } from '../src/workflows/run.ts';
import { CRAWLER, lookup, startConfluence } from './confluence-server.ts';
import { fakeClock, snapshot, T } from './worker-helpers.ts';

const LATER = '2026-12-01T10:00:00.000Z';
const v = (body: string) => `<h2>Decision</h2><p>${body}</p>`;

async function setup(t: TestContext, o: { spaces?: string[]; timeoutMs?: number } = {}) {
  const srv = await startConfluence();
  t.after(srv.close);
  const cfg: ConfluenceConfig = { site: 'acme.x.test', baseUrl: srv.base, spaces: o.spaces ?? ['1001', '1002'], pageSize: 2, timeoutMs: o.timeoutMs ?? 10_000, lookup };
  const cx = new ConfluenceConnector(cfg, oauthToken(async () => CRAWLER));
  const L = new LocalLedger(join(mkdtempSync(join(tmpdir(), 'archintel-cf-')), 'ledger'));
  const clock = fakeClock();
  const wo: WorkerOptions = {
    ledger: L, tenant: T, connector: cx, scope: cx.instance, capturedAt: '2026-12-01T00:00:00Z',
    mappings: loadJson<Mappings>(fixturePath('checkout', 'mappings.json')), clock, callTimeoutMs: 10_000,
  };
  const item = async (id: string) => (await L.corpus(T)).items.find((i) => i.nativeId === id);
  const head = async (id: string) => { const c = await L.corpus(T); const it = c.items.find((i) => i.nativeId === id)!; return c.revisions.find((r) => r.id === it.currentRevision)!.nativeRevision; };
  const coverage = async () => (await L.state(T, 'coverage')).map((c) => [c.state, c.reason]);
  return { srv, cfg, cx, L, wo, clock, item, head, coverage };
}
const listings = (log: { url: string }[], space: string) => log.filter((e) => e.url.startsWith(`/wiki/api/v2/spaces/${space}/pages`));

test('CF-01 backfill imports every allowlisted page by following returned cursors, cited by page + version + heading + digest (T01)', async (t) => {
  const { srv, cx, L, wo, head, coverage } = await setup(t);
  const job = await runWorker(wo);
  assert.equal(job.state, 'done');
  const c = await L.corpus(T);
  assert.deepEqual(c.items.map((i) => [i.instance, i.nativeId, i.parents[0]]).sort(), [
    ['confluence:acme.x.test', '2001', 'space:1001'], ['confluence:acme.x.test', '2002', 'space:1001'],
    ['confluence:acme.x.test', '2003', 'space:1001'], ['confluence:acme.x.test', '2101', 'space:1002']]);
  assert.equal(await head('2001'), '2');
  // Space 1001 has three pages at page size 2: the second listing is the returned next link.
  assert.ok(listings(srv.log, '1001').some((e) => /cursor=/.test(e.url)));
  assert.equal(listings(srv.log, '1003').length, 0, 'a space off the allowlist is never requested');

  const rev = c.revisions.find((r) => r.sourceLocator === 'resolver:confluence:acme.x.test/2001/2')!;
  const text = (await cx.read({ instance: cx.instance, nativeId: '2001', kind: 'page', parent: 'space:1001', revision: '2', authoredAt: '' }))!;
  assert.equal(rev.bodyDigest, sha256(text));
  assert.equal(rev.title, 'ADR-7 Settlement requests');
  const lines = text.toString().split('\n');
  const cited = new Set(c.claims.flatMap((k) => k.evidence));
  const spans = c.spans.filter((s) => s.revisionId === rev.id && cited.has(s.id));
  assert.equal(spans.length, 1, 'both statements sit on one line: one span');
  // #84: every heading section is a span too, with no claims.
  assert.ok(c.spans.some((s) => s.revisionId === rev.id && s.selector.heading === 'Decision' && s.text && !cited.has(s.id)));
  for (const s of spans) {
    assert.equal(s.selector.heading, 'Decision');
    assert.equal(s.selector.occurrence, 1);
    assert.equal(s.quoteDigest, sha256(lines[s.selector.lines![0] - 1]));
  }
  assert.ok(c.claims.some((k) => k.predicate === 'publishes' && k.state === 'target' && k.validFrom === '2027-01-01T00:00:00.000Z'));
  assert.deepEqual(await coverage(), [['complete', null]]);
});

test('pinned replay: the same recorded responses give an identical ledger', async (t) => {
  const a = await setup(t);
  const b = await setup(t);
  for (const s of [a, b]) { await runWorker(s.wo); await runJob(s.wo, 'reconcile'); }
  assert.deepEqual(await snapshot(b.L), await snapshot(a.L));
});

test('CF-22 an edit stores every new version since the watermark; older versions stay citable (T03)', async (t) => {
  const { srv, L, wo, head } = await setup(t);
  await runWorker(wo);
  srv.edit('2001', v('Checkout calls settlement asynchronously.'), LATER);
  srv.edit('2001', v('Checkout publishes SettlementRequested asynchronously.'), '2026-12-01T11:00:00.000Z');
  await runJob(wo, 'incremental');
  assert.equal(await head('2001'), '4');
  const revs = (await L.corpus(T)).revisions.filter((r) => r.sourceLocator.includes('/2001/')).map((r) => r.nativeRevision).sort();
  assert.deepEqual(revs, ['2', '3', '4'], 'version history where retrievable; v2 kept');
  assert.ok(srv.log.some((e) => e.url.startsWith('/wiki/api/v2/pages/2001/versions')));
});

test('CF-23 a move across allowlisted spaces is found by reconcile and decided afresh under the new space (T03, T12)', async (t) => {
  const { srv, wo, item, coverage } = await setup(t);
  await runWorker(wo);
  const before = (await item('2003'))!.parents;
  srv.move('2003', '1002'); // a move does not create a version, so the incremental listing does not see it
  await runJob(wo, 'incremental');
  assert.deepEqual((await item('2003'))!.parents, before);
  await runJob(wo, 'reconcile');
  // The item's scope is now the new space (feature 004), so every decision is asked of it; the old space's ACLs are never reused.
  assert.deepEqual([(await item('2003'))!.lifecycle, (await item('2003'))!.parents], ['active', ['space:1002']]);
  assert.deepEqual(await coverage(), [['complete', null]]);
});

test('CF-21 a move out of the allowlist hides the page pending confirmation; a trashed page is deleted (T12)', async (t) => {
  const { srv, L, wo, item } = await setup(t);
  await runWorker(wo);
  srv.move('2003', '1003');
  srv.trash('2101');
  await runJob(wo, 'incremental');
  assert.equal((await item('2101'))!.lifecycle, 'deleted', 'trash is an authoritative delete');
  assert.equal((await item('2003'))!.lifecycle, 'active', 'absence from a listing alone is not a delete');
  await runJob(wo, 'reconcile');
  assert.equal((await item('2003'))!.lifecycle, 'hidden');
  assert.deepEqual((await L.state(T, 'quarantine')).map((q) => q.errorClass), ['missing']);
});

test('missed-change recovery: a version the incremental window missed is read by reconcile (T09)', async (t) => {
  const { srv, wo, head } = await setup(t);
  await runWorker(wo);
  srv.edit('2003', v('Ledger-reconciler consumes SettlementRequested.'), '2026-10-25T00:00:00.000Z'); // older than the watermark
  await runJob(wo, 'incremental');
  assert.equal(await head('2003'), '1');
  await runJob(wo, 'reconcile');
  assert.equal(await head('2003'), '2');
});

test('CF-25 a returned cursor link off the site host or allowlisted path is refused and never followed (FR-002)', async (t) => {
  const { srv, cx, wo, coverage } = await setup(t);
  const evil = [
    (n: string) => `http://evil.x.test:${srv.port}${n}`, (n: string) => `//evil.x.test:${srv.port}${n}`,
    (n: string) => n.replace('/spaces/1001/', '/spaces/1003/'), (n: string) => n.replace('/spaces/1001/', '/spaces/1002/'),
    (n: string) => n.replace('/wiki/api/v2/', '/wiki/rest/api/'), (n: string) => `https://acme.x.test:${srv.port}${n}`,
    (n: string) => n.replace('/pages?', '/pages/../../../../admin?'),
  ];
  for (const rewrite of evil) {
    srv.hooks.rewriteNext = rewrite;
    await assert.rejects(cx.discover(cx.instance), (e: SourceError) => e.errorClass === 'malformed');
  }
  const job = await runJob(wo, 'backfill');
  assert.equal(job.state, 'failed');
  assert.deepEqual(await coverage(), [['partial', 'malformed']]);
  assert.ok(srv.log.every((e) => e.host.startsWith('acme.x.test')), 'nothing reached another host');
  assert.equal(srv.log.filter((e) => /\/spaces\/1003\/|\/rest\/api\/|admin/.test(e.url)).length, 0);
  // A stored cursor is validated again on use: a tampered one is refused before any request.
  const before = srv.log.length;
  await assert.rejects(cx.discover(cx.instance, '/wiki/api/v2/spaces/1003/pages?limit=2'), (e: SourceError) => e.errorClass === 'malformed');
  assert.equal(srv.log.length, before);
});

test('CF-30 429 with Retry-After is honored within the worker retry contract (T09, FR-005)', async (t) => {
  const { srv, wo, clock, coverage } = await setup(t);
  srv.faults.push({ path: /^\/wiki\/api\/v2\/spaces\/1001\/pages/, status: 429, headers: { 'retry-after': '3' }, times: 2 });
  const job = await runWorker(wo);
  assert.equal(job.state, 'done');
  assert.ok(clock.slept.length === 2 && clock.slept.every((ms) => ms >= 3000));
  assert.deepEqual(await coverage(), [['complete', null]]);
});

test('CF-30 403 is never retried and never retried with other credentials (T07)', async (t) => {
  const { srv, wo, item, coverage } = await setup(t);
  srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\/2002\?/, status: 403 });
  await runWorker(wo);
  assert.equal(srv.log.filter((e) => e.url.startsWith('/wiki/api/v2/pages/2002?')).length, 1);
  assert.notEqual((await item('2002'))?.lifecycle, 'active');
  assert.deepEqual(await coverage(), [['partial', 'forbidden']]);
  srv.faults.push({ path: /^\/wiki\/api\/v2\/spaces\/1002\/pages/, status: 403 });
  const job = await runJob(wo, 'reconcile');
  assert.equal(job.state, 'failed');
  assert.equal(srv.log.filter((e) => e.url.startsWith('/wiki/api/v2/spaces/1002/pages') && e.url.includes('sort=id')).length, 1);
  assert.ok(srv.log.every((e) => e.token === CRAWLER), 'one read-only credential, never broadened');
});

test('CF-14 macros and embeds are labeled unresolved; their content is never interpreted', async (t) => {
  const { cx, L, wo } = await setup(t);
  await runWorker(wo);
  const text = (await cx.read({ instance: cx.instance, nativeId: '2001', kind: 'page', parent: 'space:1001', revision: '2', authoredAt: '' }))!.toString();
  assert.match(text, /\[unresolved macro: info\]/);
  assert.match(text, /\[unresolved macro: jira\]/);
  assert.doesNotMatch(text, /ledger-reconciler|X-1/);
  const c = await L.corpus(T);
  assert.equal(c.claims.filter((k) => k.object === 'component:ledger-reconciler' && k.subject === 'component:checkout').length, 0);
  const img = (await cx.read({ instance: cx.instance, nativeId: '2101', kind: 'page', parent: 'space:1002', revision: '3', authoredAt: '' }))!.toString();
  assert.match(img, /\[unresolved ac:image\]/);
});

test('CF-24 GET-only: a full sync and delegated checks send only GETs; comments and attachments are never requested (SC-002)', async (t) => {
  const { srv, cfg, wo } = await setup(t);
  await runWorker(wo);
  srv.edit('2001', v('Checkout calls settlement.'), LATER);
  await runJob(wo, 'incremental');
  await runJob(wo, 'reconcile');
  const auth = new ConfluenceAuthority(cfg, { purposes: ['retrieve'], userCredentials: async () => oauthToken(async () => 'synthetic-user-alice') });
  const c = await wo.ledger.corpus(T);
  await authorizedView(c, principalOf(T, 'https://idp.x.test', 'alice'), new PolicyBroker(auth), ['retrieve']);
  assert.ok(srv.log.length > 10);
  assert.deepEqual([...new Set(srv.log.map((e) => e.method))], ['GET']);
  assert.equal(srv.log.filter((e) => /comment|attachment|children|descendants/.test(e.url)).length, 0);
  const sends = readFileSync(join(import.meta.dirname, '../src/connectors/http.ts'), 'utf8').match(/method:\s*'[A-Z]+'/g);
  assert.deepEqual([...new Set(sends)], ["method: 'GET'"], 'the client has no other verb');
});

test('CF-29 a redirect is never followed, a hung call times out, an http site off .test is refused', async (t) => {
  const { srv, cx } = await setup(t, { timeoutMs: 300 });
  const ref = { instance: cx.instance, nativeId: '2001', kind: 'page' as const, parent: 'space:1001', revision: '2', authoredAt: '' };
  srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\/2001\?/, status: 302, headers: { location: `http://evil.x.test:${srv.port}/x` }, times: 1 });
  await assert.rejects(cx.read(ref), (e: SourceError) => e.errorClass === 'malformed');
  assert.ok(srv.log.every((e) => e.host.startsWith('acme.x.test')));
  srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\/2001\?/, status: 0, hang: true, times: 1 });
  await assert.rejects(cx.read(ref), (e: SourceError) => e.errorClass === 'timeout');
  assert.throws(() => new ConfluenceConnector({ site: 'acme.example.com', baseUrl: 'http://acme.example.com', spaces: ['1001'] }, oauthToken(async () => 'x')), /https/);
  assert.throws(() => new ConfluenceConnector({ site: 'acme.x.test', spaces: [] }, oauthToken(async () => 'x')), /space/);
});

test('CF-02 a body in any representation other than storage is refused, never guessed', async (t) => {
  const { srv, cx } = await setup(t);
  const ref = { instance: cx.instance, nativeId: '2001', kind: 'page' as const, parent: 'space:1001', revision: '2', authoredAt: '' };
  const page = { id: '2001', status: 'current', title: 'T', spaceId: '1001', version: { number: 2, createdAt: '2026-10-15T09:00:00.000Z' } };
  for (const body of [{ atlas_doc_format: { representation: 'atlas_doc_format', value: '{}' } }, { storage: { representation: 'view', value: '<p>x</p>' } }, {}]) {
    srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\/2001\?/, status: 200, body: { ...page, body }, times: 1 });
    await assert.rejects(cx.read(ref), (e: SourceError) => e.errorClass === 'malformed');
  }
});

test('CF-21 an archived page is not imported and is hidden by reconcile, not deleted', async (t) => {
  const { srv, wo, item } = await setup(t);
  await runWorker(wo);
  srv.page('2002').status = 'archived';
  await runJob(wo, 'reconcile');
  assert.equal((await item('2002'))!.lifecycle, 'hidden');
});

test('CF-26 a version over 1 MiB of text is quarantined as oversize, never truncated', async (t) => {
  const { srv, L, wo, item } = await setup(t);
  srv.edit('2101', `<p>${'a'.repeat(1024 * 1024)}</p>`, '2026-11-02T00:00:00.000Z');
  await runJob(wo, 'backfill');
  assert.equal(await item('2101'), undefined);
  assert.deepEqual((await L.state(T, 'quarantine')).map((q) => [q.revision, q.errorClass]), [['4', 'oversize']]);
});

test('CF-27 the version walk is bounded; past the bound the sync is partial', async (t) => {
  const { srv, wo, head, coverage } = await setup(t);
  await runWorker(wo);
  for (let i = 0; i < 45; i++) srv.edit('2001', v(`Checkout calls settlement ${i}.`), new Date(Date.parse(LATER) + i * 1000).toISOString());
  await runJob(wo, 'incremental');
  assert.equal(srv.log.filter((e) => e.url.startsWith('/wiki/api/v2/pages/2001/versions')).length, 20);
  assert.equal(await head('2001'), '47', 'the head is always imported');
  assert.deepEqual(await coverage(), [['partial', 'truncated']]);
});

test('CF-28 listing page size defaults to 25 and is capped at 250', async (t) => {
  const { srv, cfg } = await setup(t);
  assert.equal(new ConfluenceConnector({ ...cfg, pageSize: undefined }, oauthToken(async () => CRAWLER)).capabilities().limits.pageSize, 25);
  const big = new ConfluenceConnector({ ...cfg, pageSize: 1000 }, oauthToken(async () => CRAWLER));
  assert.equal(big.capabilities().limits.pageSize, 250);
  await big.discover(big.instance);
  assert.match(srv.log.at(-1)!.url, /limit=250/);
});

// ---- Query-time authority: delegated reads as the end user ----

const TOKENS: Record<string, string> = { alice: 'synthetic-user-alice', bob: 'synthetic-user-bob' };
const who = (name: string) => principalOf(T, 'https://idp.x.test', name);
async function authority(t: TestContext, purposes: Purpose[] = ['retrieve', 'cite']) {
  const s = await setup(t);
  await runWorker(s.wo);
  let now = 0;
  const auth = new ConfluenceAuthority(s.cfg, {
    purposes, ttlMs: 1000, now: () => now,
    userCredentials: async (p) => (TOKENS[p.subject] ? oauthToken(async () => TOKENS[p.subject]) : null),
  });
  const corpus = await s.L.corpus(T);
  const refs = corpus.revisions.map((r) => sourceRef(corpus, r));
  // One broker is one request.
  const pagesFor = async (name: string, broker = new PolicyBroker(auth)) =>
    (await authorizedView(corpus, who(name), broker, ['retrieve'])).items.map((i) => i.nativeId).sort();
  return { ...s, auth, corpus, refs, pagesFor, tick: (ms: number) => { now += ms; } };
}

test('inherited restriction: a page under a restricted parent is denied by the user\'s own delegated read (T07, US2-1)', async (t) => {
  const { srv, pagesFor } = await authority(t);
  assert.deepEqual(await pagesFor('alice'), ['2001', '2101'], '2002 is restricted; 2003 inherits it');
  assert.deepEqual(await pagesFor('bob'), ['2001', '2002', '2003', '2101']);
  assert.ok(srv.log.some((e) => e.token === 'synthetic-user-alice' && e.url === '/wiki/api/v2/pages/2003'), 'decided by an actual read as alice');
});

test('a restriction added between requests: the next request reads again and is denied (T07, T12, spec 005)', async (t) => {
  const { srv, auth, corpus, pagesFor } = await authority(t);
  const reads = () => srv.log.filter((e) => e.token === TOKENS.alice && /\/pages\/\d+/.test(e.url)).length;
  assert.deepEqual(await pagesFor('alice'), ['2001', '2101']);
  const n = reads();
  const epoch = auth.epoch;
  srv.restrict('2001', ['sre']);
  assert.deepEqual(await pagesFor('alice'), ['2101'], 'no positive grant is reused by a later request');
  assert.equal(reads(), 2 * n, 'the second request read every page again');
  assert.ok(auth.epoch > epoch);
  const r2001 = corpus.revisions.filter((r) => r.sourceLocator.includes('/2001/')).map((r) => sourceRef(corpus, r));
  for (const r of r2001) assert.equal(await auth.check(who('alice'), r, 'retrieve', {}), 'deny');
});

test('spec 007 US3 AS2 / T12: a restriction added between the view and the final check is withheld from that request\'s output', async (t) => {
  const { srv, auth, corpus } = await authority(t);
  const ingest = { corpus } as unknown as Ingest;
  const pages = (hooks?: WorkflowContext['hooks']) => authorized({ ingest, authority: auth, principal: who('alice'), hooks }, ['retrieve'], (v) => v.items.map((i) => i.nativeId).sort());
  assert.deepEqual(await pages(), ['2001', '2101']);
  assert.deepEqual(await pages({ beforeFinalCheck: () => srv.restrict('2001', ['sre']) }), ['2101'], 'the recheck read 2001 again and was denied');
});

test('a group removed from a space removes that space\'s content on the next query (US2-2)', async (t) => {
  const { srv, pagesFor } = await authority(t);
  srv.removeGroup('1002', 'arch-readers');
  assert.deepEqual(await pagesFor('alice'), ['2001']);
});

test('unknown fails closed: outage, missing user token; purpose policy denies', async (t) => {
  const { srv, auth, refs, pagesFor } = await authority(t, ['retrieve']);
  srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\//, status: 500, times: 1000 });
  for (const r of refs) assert.equal(await auth.check(who('alice'), r, 'retrieve', {}), 'unknown');
  srv.faults.length = 0;
  assert.deepEqual(await pagesFor('mallory'), [], 'no delegated token: unknown');
  assert.deepEqual(await pagesFor('alice'), ['2001', '2101']);
  assert.equal(await auth.check(who('alice'), refs.find((r) => r.nativeId === '2101')!, 'cite', {}), 'deny', 'cite is not an allowed purpose');
});

test('#43: each request reads as the user once per page; within it the answer is shared until the TTL; a failed read denies', async (t) => {
  const { srv, auth, pagesFor, tick } = await authority(t, ['retrieve']);
  const reads = () => srv.log.filter((e) => e.token === TOKENS.bob && /\/pages\/\d+/.test(e.url)).length;
  const request = new PolicyBroker(auth);
  assert.deepEqual(await pagesFor('bob', request), ['2001', '2002', '2003', '2101'], 'decided by delegated reads');
  const n = reads();
  assert.ok(n > 0);
  assert.deepEqual(await pagesFor('bob', request), ['2001', '2002', '2003', '2101']);
  assert.equal(reads(), n, 'a second view in the same request reuses the reads');
  assert.deepEqual(await pagesFor('bob'), ['2001', '2002', '2003', '2101']);
  assert.equal(reads(), 2 * n, 'a later request reads again');
  tick(1001);
  srv.faults.push({ path: /^\/wiki\/api\/v2\/pages\//, status: 500, times: 1000 });
  assert.deepEqual(await pagesFor('bob', request), [], 'expired within the request: read again, and the failed reads are unknown');
  assert.equal(reads(), 3 * n);
});

test('a page moved to another space is denied until a fresh sync, even when the user can read it', async (t) => {
  const { srv, pagesFor } = await authority(t);
  srv.move('2101', '1001');
  assert.deepEqual(await pagesFor('alice'), ['2001']);
});
