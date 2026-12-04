// Feature 010 US2 (#24; R1, R7): the native MediaWiki connector against synthetic Action API responses
// from a local server, and the mw1 wikitext converter. No real wiki, no real token. Live behavior stays
// BLOCKED until an approved test wiki and its source owner's approval exist.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { authorizedView, sourceRef } from '../src/authz.ts';
import { oauthToken } from '../src/connectors/confluence.ts';
import { MediaWikiAuthority, MediaWikiConnector, type MediaWikiConfig } from '../src/connectors/mediawiki.ts';
import { SourceError } from '../src/connectors/port.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { wikitextToText } from '../src/extract/wikitext.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { Purpose } from '../src/model.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { principalOf } from '../src/policy/identity.ts';
import { sha256 } from '../src/util.ts';
import { connectorFor, scopeWorker } from '../src/worker/scopes.ts';
import { runJob, runWorker, type WorkerOptions } from '../src/worker/worker.ts';
import type { Ingest } from '../src/ingest.ts';
import { authorized, type WorkflowContext } from '../src/workflows/run.ts';
import { lookup } from './confluence-server.ts';
import { CRAWLER, startMediaWiki } from './mediawiki-server.ts';
import { fakeClock, T } from './worker-helpers.ts';

const SCOPE = 'mediawiki:wiki.x.test';
const LATER = '2026-12-01T10:00:00Z';
const at = (h: number) => new Date(Date.parse(LATER) + h * 3600_000).toISOString();
const ref = (nativeId: string, revision: string, parent = 'ns:0') => ({ instance: SCOPE, nativeId, kind: 'page' as const, parent, revision, authoredAt: '' });

async function setup(t: TestContext, o: { timeoutMs?: number } = {}) {
  const srv = await startMediaWiki();
  t.after(srv.close);
  const cfg: MediaWikiConfig = { site: 'wiki.x.test', baseUrl: srv.base, namespaces: [0, 4], pageSize: 2, timeoutMs: o.timeoutMs ?? 10_000, lookup };
  const cx = new MediaWikiConnector(cfg, oauthToken(async () => CRAWLER));
  const L = new LocalLedger(join(mkdtempSync(join(tmpdir(), 'archintel-mw-')), 'ledger'));
  t.after(() => L.close());
  const clock = fakeClock();
  const wo: WorkerOptions = {
    ledger: L, tenant: T, connector: cx, scope: cx.instance, capturedAt: '2026-12-01T00:00:00Z',
    mappings: loadJson<Mappings>(fixturePath('checkout', 'mappings.json')), clock, callTimeoutMs: 10_000,
  };
  const item = async (id: string) => (await L.corpus(T)).items.find((i) => i.nativeId === id);
  const revs = async (id: string) => (await L.corpus(T)).revisions.filter((r) => r.sourceLocator.includes(`/${id}/`)).map((r) => r.nativeRevision).sort();
  const head = async (id: string) => { const c = await L.corpus(T); return c.revisions.find((r) => r.id === c.items.find((i) => i.nativeId === id)!.currentRevision)!; };
  const coverage = async () => (await L.state(T, 'coverage')).map((c) => [c.state, c.reason]);
  return { srv, cfg, cx, L, wo, clock, item, revs, head, coverage };
}

test('MW-01 backfill: identity is site + page ID + revision ID, cited by section heading and digest; continuation followed (T01)', async (t) => {
  const { srv, cx, L, wo, head, coverage } = await setup(t);
  assert.equal((await runWorker(wo)).state, 'done');
  const c = await L.corpus(T);
  assert.deepEqual(c.items.map((i) => [i.instance, i.nativeId, i.parents[0]]).sort(), [
    [SCOPE, '3001', 'ns:0'], [SCOPE, '3002', 'ns:0'], [SCOPE, '3003', 'ns:4'], [SCOPE, '3004', 'ns:0']]);
  assert.equal((await head('3001')).nativeRevision, '5006');
  assert.ok(srv.log.some((e) => /gapcontinue=/.test(e.url)), 'namespace 0 has three pages at page size 2');
  assert.ok(srv.log.every((e) => !/gapnamespace=100/.test(e.url)), 'a namespace off the allowlist is never requested');

  const rev = c.revisions.find((r) => r.sourceLocator === `resolver:${SCOPE}/3001/5006`)!;
  const text = (await cx.read(ref('3001', '5006')))!;
  assert.equal(rev.bodyDigest, sha256(text));
  assert.equal(rev.title, 'ADR-9 Settlement events');
  const lines = text.toString().split('\n');
  const cited = new Set(c.claims.flatMap((k) => k.evidence));
  const spans = c.spans.filter((s) => s.revisionId === rev.id && cited.has(s.id));
  assert.equal(spans.length, 1);
  assert.deepEqual([spans[0].selector.heading, spans[0].selector.occurrence], ['Decision', 1]);
  assert.equal(spans[0].quoteDigest, sha256(lines[spans[0].selector.lines![0] - 1]));
  assert.ok(c.spans.some((s) => s.revisionId === rev.id && s.selector.heading === 'Context' && s.text?.includes('reconciled later')));
  assert.ok(c.claims.some((k) => k.predicate === 'publishes' && k.state === 'target' && k.validFrom === '2027-01-01T00:00:00.000Z'));
  assert.deepEqual(await coverage(), [['complete', null]]);
});

test('MW-02 redirect pages are never items: excluded by the listing and skipped if one is returned (US2-3)', async (t) => {
  const { srv, cx, L, wo } = await setup(t);
  await runWorker(wo);
  assert.ok(!(await L.corpus(T)).items.some((i) => i.nativeId === '3005'));
  assert.ok(srv.log.filter((e) => e.url.includes('generator=allpages')).every((e) => e.url.includes('gapfilterredir=nonredirects')));
  srv.faults.push({ path: /generator=allpages/, status: 200, times: 1, body: { query: { pages: [
    { pageid: 3005, ns: 0, title: 'Settlement ADR', redirect: true, revisions: [{ revid: 5005, timestamp: '2026-10-22T09:00:00Z' }] }] } } });
  assert.deepEqual((await cx.discover(SCOPE)).entries, []);
});

test('MW-03 a move keeps the page ID: same item, new head and title; the redirect left behind is not an item (US2-3, T03)', async (t) => {
  const { srv, L, wo, item, head, coverage } = await setup(t);
  await runWorker(wo);
  const before = (await L.corpus(T)).items.length;
  srv.move(3002, 'Checkout architecture', LATER);
  await runJob(wo, 'incremental');
  assert.equal((await L.corpus(T)).items.length, before, 'no new item for the move or its redirect');
  assert.deepEqual([(await item('3002'))!.lifecycle, (await head('3002')).title], ['active', 'Checkout architecture']);
  assert.deepEqual(await (async () => (await L.corpus(T)).revisions.filter((r) => r.sourceLocator.includes('/3002/')).length)(), 2, 'the earlier revision stays citable');

  srv.move(3002, 'Project:Checkout architecture', at(1), 4); // to another allowlisted namespace: decided under the new scope
  await runJob(wo, 'incremental');
  assert.deepEqual((await item('3002'))!.parents, ['ns:4']);

  srv.move(3002, 'Restricted:Checkout architecture', at(2), 100); // off the allowlist: hidden by reconcile
  srv.remove(3004); // deleted: absent from the listing, hidden by reconcile, never tombstoned from absence
  await runJob(wo, 'incremental');
  assert.equal((await item('3002'))!.lifecycle, 'active');
  await runJob(wo, 'reconcile');
  assert.deepEqual([(await item('3002'))!.lifecycle, (await item('3004'))!.lifecycle], ['hidden', 'hidden']);
  assert.deepEqual(await coverage(), [['complete', null]]);
});

test('MW-04 history since the watermark follows rvcontinue; deleted or suppressed revisions are never read (US2-2, T03)', async (t) => {
  const { srv, cx, wo, revs, coverage } = await setup(t);
  await runWorker(wo);
  for (let i = 0; i < 3; i++) srv.edit(3001, `== Decision ==\nCheckout calls Settlement ${i}.\n`, at(i));
  const [r1, r2, r3] = srv.page(3001).revisions.slice(-3).map((r) => r.revid);
  srv.hide(r2, 'suppressed');
  await runJob(wo, 'incremental');
  assert.deepEqual(await revs('3001'), ['5006', String(r1), String(r3)].sort(), 'the suppressed revision is skipped');
  assert.ok(srv.log.some((e) => /pageids=3001.*rvcontinue=/.test(e.url)));
  assert.deepEqual(await coverage(), [['complete', null]]);
  srv.hide(5001, 'text');
  for (const id of [r2, 5001]) await assert.rejects(cx.read(ref('3001', String(id))), (e: SourceError) => e.errorClass === 'forbidden');
  assert.ok(!srv.log.some((e) => e.token !== CRAWLER), 'one read-only credential');
});

test('MW-05 continuation is validated when returned and again on use; a tampered cursor is refused before any request', async (t) => {
  const { srv, cx, wo, coverage } = await setup(t);
  for (const bad of [{ gapcontinue: 'X', action: 'parse' }, { gapcontinue: 'X', gapnamespace: '100' }, { rvcontinue: '1' }] as Record<string, string>[]) {
    srv.hooks.rewriteContinue = () => bad;
    await assert.rejects(cx.discover(SCOPE), (e: SourceError) => e.errorClass === 'malformed');
  }
  assert.equal((await runJob(wo, 'backfill')).state, 'failed');
  assert.deepEqual(await coverage(), [['partial', 'malformed']]);
  const before = srv.log.length;
  for (const c of ['100|', '0|action=parse', '0', 'x|', '|']) await assert.rejects(cx.discover(SCOPE, c), (e: SourceError) => e.errorClass === 'malformed');
  assert.equal(srv.log.length, before);
  assert.ok(srv.log.every((e) => e.host.startsWith('wiki.x.test') && e.url.startsWith('/w/api.php?')));
});

test('MW-06 API errors sent with status 200 map to classes: rate limits honored, denial never retried, other models unsupported', async (t) => {
  const { srv, cx, wo, clock, item, coverage } = await setup(t);
  srv.faults.push({ path: /generator=allpages/, status: 200, headers: { 'retry-after': '3' }, body: { error: { code: 'maxlag' } }, times: 2 });
  srv.faults.push({ path: /revids=5002/, status: 200, body: { error: { code: 'readapidenied' } } });
  assert.equal((await runJob(wo, 'backfill')).state, 'done');
  assert.ok(clock.slept.length === 2 && clock.slept.every((ms) => ms >= 3000));
  assert.equal(await item('3002'), undefined);
  assert.equal(srv.log.filter((e) => /revids=5002/.test(e.url)).length, 1, 'forbidden is never retried');
  const body = (model: string) => ({ query: { pages: [{ pageid: 3004, ns: 0, title: 'T', revisions: [{ revid: 5004, timestamp: '2026-10-21T09:00:00Z', slots: { main: { contentmodel: model, content: '{}' } } }] }] } });
  srv.faults.push({ path: /revids=5004/, status: 200, body: body('json'), times: 1 });
  await assert.rejects(cx.read(ref('3004', '5004')), (e: SourceError) => e.errorClass === 'unsupported');
  srv.faults.push({ path: /revids=5004/, status: 200, body: { query: { badrevids: { 5004: { revid: 5004, missing: true } } } }, times: 1 });
  await assert.rejects(cx.read(ref('3004', '5004')), (e: SourceError) => e.errorClass === 'not-found');
  assert.deepEqual(await coverage(), [['partial', 'forbidden']]);
});

test('MW-07 connectorFor builds the mediawiki kind with the token from the named variable; GET-only', async (t) => {
  const { srv, L } = await setup(t);
  const connectors = { [SCOPE]: { kind: 'mediawiki' as const, site: 'wiki.x.test', baseUrl: srv.base, namespaces: [0], lookup, tokenEnv: 'ARCHINTEL_TEST_MEDIAWIKI_TOKEN' } };
  delete process.env.ARCHINTEL_TEST_MEDIAWIKI_TOKEN;
  assert.throws(() => connectorFor(SCOPE, fixturePath('checkout'), '/nonexistent', connectors), /ARCHINTEL_TEST_MEDIAWIKI_TOKEN/);
  process.env.ARCHINTEL_TEST_MEDIAWIKI_TOKEN = CRAWLER;
  assert.throws(() => connectorFor('mediawiki:other.x.test', fixturePath('checkout'), '/nonexistent', { 'mediawiki:other.x.test': connectors[SCOPE] }), /scope must be mediawiki:wiki.x.test/);
  const job = await runWorker({ ...scopeWorker(fixturePath('checkout'), L, SCOPE, '/nonexistent', { connectors }), tenant: 'mw' });
  assert.equal(job.state, 'done');
  assert.deepEqual((await L.corpus('mw')).items.map((i) => i.nativeId).sort(), ['3001', '3002', '3004']);
  assert.deepEqual([...new Set(srv.log.map((e) => e.method))], ['GET']);
  assert.ok(srv.log.every((e) => e.token === CRAWLER));
  assert.throws(() => new MediaWikiConnector({ site: 'w.example.com', baseUrl: 'http://w.example.com/w/api.php', namespaces: [0] }, oauthToken(async () => 'x')), /https/);
  assert.throws(() => new MediaWikiConnector({ site: 'wiki.x.test', namespaces: [] }, oauthToken(async () => 'x')), /namespace/);
});

test('MW-08 mw1: headings, paragraphs, lists and links become md2 text; templates, tags, files and tables are labeled, never expanded', () => {
  const { text, unresolved } = wikitextToText([
    '{{Infobox|a={{nested}}|b}}', '= Context =', "Settlement is '''requested''' and", 'reconciled later.<ref name="r">Checkout calls ledger-reconciler.</ref>',
    '<!-- Checkout calls hidden. -->', '== Decision ==', 'Checkout publishes SettlementRequested.', '== Decision ==', '* See [[Checkout overview|the overview]] and [[Ledger]].',
    '# [https://x.test/a docs] [https://x.test/b]', '[[File:a.png|thumb|A [[link]] caption]][[Category:ADR]]', '{| class="wikitable"', '| Checkout calls x.', '|}',
    '#hash start', ':indented', '<syntaxhighlight lang="ts">Checkout calls y.</syntaxhighlight> tail <br/> end', '----', '{{unclosed', 'Checkout calls z.',
  ].join('\n'), 'T');
  const body = text.split('\n---\n')[1].trimEnd();
  assert.equal(body, [
    '[unresolved template: Infobox]', '# Context', 'Settlement is requested and reconciled later. [unresolved tag: ref]', '## Decision',
    'Checkout publishes SettlementRequested.', '## Decision', '- See the overview and Ledger.', '- docs [unresolved link]', '[unresolved file]',
    '[unresolved table]', '- hash start', 'indented', '[unresolved tag: syntaxhighlight] tail end', '[unresolved template: unclosed]',
  ].join('\n\n'));
  assert.equal(unresolved.length, 7);
  assert.match(text, /^---\ntitle: "T"\nrepresentation: wikitext\nconverter: mw1\nsource-digest: "sha256:[0-9a-f]{64}"\nunresolved: 7\n---\n/);
  const md = extractMarkdown(text);
  assert.deepEqual(md.headings.map((h) => [h.text, h.level, h.occurrence]), [['Context', 1, 1], ['Decision', 2, 1], ['Decision', 2, 2]]);
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object, s.heading!.occurrence]), [['Checkout', 'publishes', 'SettlementRequested', 1]]);
  assert.equal(wikitextToText('Text\n:#not a heading', 'T').text.split('\n---\n')[1], 'Text\n\n\\#not a heading\n', 'body text never becomes a heading');
});

// ---- Query-time authority: delegated reads as the end user, each revision checked on its own ----

const TOKENS: Record<string, string> = { alice: 'synthetic-user-alice', nobody: 'synthetic-user-nobody' };
const who = (name: string) => principalOf(T, 'https://idp.x.test', name);
async function authority(t: TestContext, purposes: Purpose[] = ['retrieve', 'cite']) {
  const s = await setup(t);
  await runWorker(s.wo);
  s.srv.edit(3001, '== Decision ==\nCheckout calls Settlement.\n', LATER); // 5006 becomes an old revision
  await runJob(s.wo, 'incremental');
  let now = 0;
  const auth = new MediaWikiAuthority(s.cfg, {
    purposes, ttlMs: 1000, now: () => now,
    userCredentials: async (p) => (TOKENS[p.subject] ? oauthToken(async () => TOKENS[p.subject]) : null),
  });
  const corpus = await s.L.corpus(T);
  const refs = corpus.revisions.map((r) => sourceRef(corpus, r));
  // Each call is one request: decisions are never shared with a later one (#43).
  const decisions = async (name: string, purpose: Purpose = 'retrieve') => {
    const request = {};
    return Promise.all(refs.map(async (r) => ({ r, d: await auth.check(who(name), r, purpose, request) })));
  };
  const revisionsFor = async (name: string) => (await decisions(name)).filter((x) => x.d === 'allow').map(({ r }) => `${r.nativeId}@${r.revision}`).sort();
  const pagesFor = async (name: string) => (await authorizedView(corpus, who(name), new PolicyBroker(auth), ['retrieve'])).items.map((i) => i.nativeId).sort();
  return { ...s, auth, corpus, refs, decisions, revisionsFor, pagesFor, tick: (ms: number) => { now += ms; } };
}

test('MW-09 a suppressed or deleted old revision is denied even though the current page is public (US2-2, T07)', async (t) => {
  const { srv, revisionsFor, pagesFor } = await authority(t);
  const headId = String(srv.page(3001).revisions.at(-1)!.revid);
  assert.ok((await revisionsFor('alice')).includes('3001@5006'));
  srv.hide(5006, 'suppressed');
  const allowed = await revisionsFor('alice');
  assert.ok(!allowed.includes('3001@5006') && allowed.includes(`3001@${headId}`));
  assert.deepEqual(await pagesFor('alice'), ['3001', '3002', '3003', '3004'], 'the current page stays visible');
  assert.ok(srv.log.some((e) => e.token === 'synthetic-user-alice' && /revids=5006&rvprop=ids%7Ccontent/.test(e.url)), 'decided by its own read as alice');
  srv.hide(5006, 'text');
  assert.ok(!(await revisionsFor('alice')).includes('3001@5006'), 'deleted text without suppression is denied too');
});

test('spec 007 US3 AS2: a revision suppressed between the view and the final check is withheld from that request\'s output', async (t) => {
  const { srv, auth, corpus } = await authority(t);
  const ingest = { corpus } as unknown as Ingest;
  const revs = (hooks?: WorkflowContext['hooks']) => authorized({ ingest, authority: auth, principal: who('alice'), hooks }, ['retrieve'], (v) => v.revisions.map((r) => r.nativeRevision));
  assert.ok((await revs()).includes('5006'));
  assert.ok(!(await revs({ beforeFinalCheck: () => srv.hide(5006, 'suppressed') })).includes('5006'));
});

test('MW-10 unknown fails closed; no read right denies; moved or deleted pages are denied until a fresh sync', async (t) => {
  const { srv, auth, refs, decisions, revisionsFor } = await authority(t, ['retrieve']);
  const only = async (name: string) => [...new Set((await decisions(name)).map((x) => x.d))];
  assert.deepEqual(await revisionsFor('nobody'), [], 'readapidenied');
  assert.deepEqual(await only('nobody'), ['deny']);
  assert.deepEqual(await only('mallory'), ['unknown'], 'no delegated token');
  srv.faults.push({ path: /revids=/, status: 500, times: 1000 });
  assert.deepEqual(await only('alice'), ['unknown'], 'outage');
  srv.faults.length = 0;
  assert.equal((await revisionsFor('alice')).length, refs.length);
  assert.equal(await auth.check(who('alice'), refs[0], 'cite', {}), 'deny', 'cite is not an allowed purpose');
  const reads = () => srv.log.filter((e) => e.token === 'synthetic-user-alice' && /revids=/.test(e.url)).length;
  const n = reads();
  assert.equal((await revisionsFor('alice')).length, refs.length);
  assert.equal(reads(), n + refs.length, 'a later request reads every revision again; no grant is reused (#43)');
  srv.move(3002, 'Project:Checkout', LATER, 4);
  srv.remove(3004);
  assert.deepEqual((await revisionsFor('alice')).map((r) => r.split('@')[0]), ['3001', '3001', '3003']);
});
