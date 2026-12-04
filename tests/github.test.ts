// Feature 007 (R1, R7; T01, T03, T07, T09, T12): the GitHub connector against recorded synthetic
// responses served on 127.0.0.1. These tests never reach api.github.com and close no live requirement.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { authorizedView } from '../src/authz.ts';
import { GithubApi, GithubAuthority, GithubConnector, materialize } from '../src/connectors/github.ts';
import { ReadOnlyHttp } from '../src/connectors/http.ts';
import { SourceError, type Connector, type ItemRef } from '../src/connectors/port.ts';
import { extractCommit } from '../src/extract/proofmesh.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { principalOf } from '../src/policy/identity.ts';
import { git } from '../src/sources/git.ts';
import { runJob, type WorkerOptions } from '../src/worker/worker.ts';
import type { Ingest } from '../src/ingest.ts';
import { authorized, type WorkflowContext } from '../src/workflows/run.ts';
import { A, api, B, connector, R, recorded, replayServer, shop, TOKEN, type Replay } from './github-server.ts';
import { fakeClock, snapshot, T } from './worker-helpers.ts';

const SCOPE = 'gh-x';
const ISSUER = 'https://idp.x.test';
const rootTree = (c: string) => (recorded.responses[`GET ${R}/git/commits/${c}`].body as { tree: { sha: string } }).tree.sha;
const blobKey = (c: string, path: string) => {
  const body = recorded.responses[`GET ${R}/git/trees/${rootTree(c)}?recursive=1`].body as { tree: { path: string; sha: string }[]; truncated: boolean };
  const e = (body.truncated ? fullTree(c) : body.tree).find((x) => x.path === path)!;
  return `GET ${R}/git/blobs/${e.sha}`;
};
/** The complete recursive listing of a commit, rebuilt from the recorded per-tree answers. */
const fullTree = (c: string, sha = rootTree(c), prefix = ''): { path: string; sha: string; type?: string }[] =>
  (recorded.responses[`GET ${R}/git/trees/${sha}`].body as { tree: { path: string; sha: string; type: string }[] }).tree
    .flatMap((e) => e.type === 'tree' ? fullTree(c, e.sha, `${prefix}${e.path}/`) : [{ ...e, path: prefix + e.path }]);

async function withServer(fn: (srv: Replay) => Promise<void>) {
  const srv = await replayServer();
  try { await fn(srv); } finally { await srv.close(); }
}
function worker(gh: Connector, L = new LocalLedger(mkdtempSync(join(tmpdir(), 'archintel-gh-')))) {
  const clock = fakeClock();
  const o: WorkerOptions = {
    ledger: L, tenant: T, connector: gh, scope: SCOPE, capturedAt: '2026-12-01T00:00:00Z',
    mappings: loadJson<Mappings>(fixturePath('checkout', 'mappings.json')), clock, callTimeoutMs: 10_000,
  };
  return { o, L, clock };
}
const items = async (L: LocalLedger) => Object.fromEntries((await L.corpus(T)).items.map((i) => [i.nativeId, i]));
const revOf = async (L: LocalLedger, nativeId: string) => {
  const c = await L.corpus(T);
  return c.revisions.find((r) => r.id === c.items.find((i) => i.nativeId === nativeId)!.currentRevision)!;
};
const SUPPORTED_A = ['1001:README.md', '1001:bin/run.sh', '1001:docs/adr/0001-x.md', '1001:src/deep/a/b/c.py', '1001:src/pay.py'];

test('pinned backfill: every regular blob is read or listed as excluded; a truncated tree is walked to completion', () => withServer(async (srv) => {
  const gh = connector(srv, A);
  const { o, L } = worker(gh);
  const job = await runJob(o, 'backfill');
  assert.equal(job.state, 'done');
  const got = await items(L);
  assert.deepEqual(Object.keys(got).sort(), SUPPORTED_A);
  for (const it of Object.values(got)) assert.deepEqual([it.parents, it.lifecycle], [['repo:1001'], 'active']);
  for (const id of SUPPORTED_A) assert.equal((await revOf(L, id)).nativeRevision, A, 'revision = pinned commit');
  assert.deepEqual(gh.excluded.map((e) => [e.nativeId, e.reason]), [
    ['1001:assets/logo.png', 'binary'], ['1001:big/data.txt', 'oversize'], ['1001:link', 'symlink'], ['1001:media/video.bin', 'lfs'], ['1001:src/shop_pb.py', 'generated'], ['1001:vendor/lib', 'submodule'],
  ]);
  assert.deepEqual((await L.state(T, 'quarantine')).map((q) => q.errorClass).sort(), ['oversize', 'unsupported', 'unsupported', 'unsupported']);
  // The recursive answer was truncated; subtrees were walked, so the listing is complete. Oversize text is a flagged gap.
  assert.ok(srv.requests.some((r) => r.path === `${R}/git/trees/${rootTree(A)}`), 'root walked non-recursively');
  assert.ok(!srv.requests.some((r) => r.path.includes(`/git/blobs/${fullTree(A).find((e) => e.path === 'big/data.txt')!.sha}`)), 'oversize blob never fetched');
  assert.deepEqual((await L.state(T, 'coverage')).map((c) => [c.state, c.reason]), [['partial', 'oversize']]);
}));

test('pinned replay: the same commit twice gives identical ledgers', () => withServer(async (srv) => {
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const { o, L } = worker(connector(srv, A));
    await runJob(o, 'backfill');
    runs.push(await snapshot(L));
  }
  assert.deepEqual(runs[0], runs[1]);
}));

test('a tree that stays truncated is partial, never complete', () => withServer(async (srv) => {
  const flat = recorded.responses[`GET ${R}/git/trees/${rootTree(A)}`].body as object;
  srv.set(`GET ${R}/git/trees/${rootTree(A)}`, { status: 200, body: { ...flat, truncated: true } });
  const gh = connector(srv, A);
  assert.equal((await gh.discover(SCOPE)).completeness, 'partial');
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  assert.match(String((await L.state(T, 'coverage'))[0].reason), /truncated/);
}));

test('incremental between pinned commits: edit, rename and delete become revisions at the changing commit', () => withServer(async (srv) => {
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  const job = await runJob({ ...o, connector: connector(srv, B) }, 'incremental');
  assert.equal(job.state, 'done');
  const got = await items(L);
  assert.equal((await revOf(L, '1001:src/pay.py')).nativeRevision, B, 'edit → new revision at B');
  assert.equal((await revOf(L, '1001:src/deep/a/b/c.py')).nativeRevision, A, 'unchanged stays at A');
  assert.equal(got['1001:src/new.py'].lifecycle, 'active');
  assert.equal(got['1001:README.md'].lifecycle, 'deleted', 'absent at B');
  assert.equal(got['1001:docs/adr/0001-x.md'].lifecycle, 'deleted');
  assert.equal(got['1001:docs/adr/0001-checkout.md'].lifecycle, 'active');
  const link = (await L.corpus(T)).claims.find((k) => k.predicate === 'renamed-from')!;
  assert.deepEqual([link.subject, link.object, link.attrs.review], [got['1001:docs/adr/0001-checkout.md'].id, got['1001:docs/adr/0001-x.md'].id, 'pending']);
  assert.ok(srv.requests.some((r) => r.path.startsWith(`${R}/commits?sha=${B}&since=2026-11-02T09%3A58%3A00.000Z`)), 'since = watermark minus overlap');
}));

test('missed change recovery: a reconcile at the later pin reads what was missed and hides what is gone', () => withServer(async (srv) => {
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  await runJob({ ...o, connector: connector(srv, B) }, 'reconcile'); // no incremental ran
  const got = await items(L);
  assert.equal((await revOf(L, '1001:src/pay.py')).nativeRevision, B);
  assert.equal(got['1001:src/new.py'].lifecycle, 'active');
  assert.equal(got['1001:README.md'].lifecycle, 'hidden', 'missing from a complete listing: hidden pending confirmation');
  assert.equal(got['1001:docs/adr/0001-x.md'].lifecycle, 'hidden');
}));

test('a repository removed from the installation: reconcile hides all of its content; incremental fails closed', () => withServer(async (srv) => {
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  srv.set(`GET ${R}`, { status: 404, body: { message: 'Not Found' } });
  const inc = await runJob({ ...o, connector: connector(srv, A) }, 'incremental');
  assert.deepEqual([inc.state, inc.reasons], ['failed', ['not-found']]);
  await runJob({ ...o, connector: connector(srv, A) }, 'reconcile');
  assert.deepEqual(Object.values(await items(L)).map((i) => i.lifecycle), SUPPORTED_A.map(() => 'hidden'));
  // Another repository now holding the name is not the selected one.
  srv.set(`GET ${R}`, { status: 200, body: { id: 9, fork: false, private: true, default_branch: 'main' } });
  await assert.rejects(connector(srv, A).discover(SCOPE), (e: unknown) => e instanceof SourceError && e.errorClass === 'not-found');
}));

test('delegated access: only callers GitHub grants read see the repository; every request asks GitHub, so a revocation between requests is seen', () => withServer(async (srv) => {
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  let now = Date.parse('2026-12-01T00:00:00Z');
  const users = [{ issuer: ISSUER, subject: 'sub-reader', login: 'reader-x', id: 501 }, { issuer: ISSUER, subject: 'sub-outsider', login: 'outsider-x', id: 502 }];
  const authority = new GithubAuthority({ instance: SCOPE, repos: [shop(A)], api: api(srv), users, now: () => now });
  const corpus = await L.corpus(T);
  const reader = principalOf(T, ISSUER, 'sub-reader'), outsider = principalOf(T, ISSUER, 'sub-outsider'), stranger = principalOf(T, ISSUER, 'sub-none');
  // One broker is one request.
  const visible = async (p: typeof reader, broker = new PolicyBroker(authority)) => (await authorizedView(corpus, p, broker, ['retrieve', 'cite'])).items.length;

  const PERM = `${R}/collaborators/reader-x/permission`;
  const asks = () => srv.requests.filter((r) => r.path === PERM).length;
  const ref = { instance: SCOPE, scope: '1001', nativeId: '1001:src/pay.py', revision: A, isCurrent: true };

  // Within one request every file of the repository shares one answer (#43).
  const request = new PolicyBroker(authority);
  assert.equal(await visible(reader, request), SUPPORTED_A.length, 'decided live on the first check');
  assert.equal(asks(), 1, 'one request for the whole view, not one per file');
  assert.equal(await visible(reader, request), SUPPORTED_A.length);
  assert.equal(asks(), 1, 'a second view in the same request reuses it');
  assert.equal(await visible(outsider), 0, 'permission none → deny');
  assert.equal(await visible(stranger), 0, 'no GitHub identity → deny');
  assert.equal(await authority.check(reader, { ...ref, scope: '9999', nativeId: '9999:a.py' }, 'retrieve', {}), 'unknown', 'an unselected repository is never asked');

  // Spec 005: no positive grant is reused by a later request. A grant revoked between two requests is denied in the second.
  assert.equal(await visible(reader), SUPPORTED_A.length);
  assert.equal(asks(), 2, 'the next request asks again');
  srv.set(`GET ${PERM}`, { status: 200, body: { permission: 'none', user: { login: 'reader-x', id: 501 } } });
  const epoch = authority.epoch;
  assert.equal(await visible(reader), 0, 'revoked between requests');
  assert.equal(asks(), 3);
  assert.ok(authority.epoch > epoch, 'a changed decision bumps the policy epoch');

  // Within a request an answer older than maxAgeMs is asked again; a failure or a reused login is unknown (fail closed).
  for (const reply of [{ status: 502, body: {} }, { status: 200, body: { permission: 'admin', user: { login: 'reader-x', id: 999 } } }]) {
    srv.set(`GET ${PERM}`, reply);
    now += 31_000;
    const before = asks();
    assert.equal(await authority.check(reader, ref, 'retrieve', request), 'unknown');
    assert.equal(asks(), before + 1, 'the expired decision was asked again');
  }
  srv.clear(`GET ${PERM}`);
  const gh = new GithubConnector({ instance: SCOPE, repos: [shop(A)], api: api(srv), authority });
  assert.equal(await gh.authorize(reader, ref, 'retrieve'), 'allow');

  // A source that never answers is unknown once the client times out.
  srv.set(`GET ${PERM}`, { status: 200, hang: true });
  const slow = new GithubAuthority({ instance: SCOPE, repos: [shop(A)], api: api(srv, { timeoutMs: 200 }), users });
  assert.equal(await slow.check(reader, ref, 'retrieve', {}), 'unknown');
}));

test('spec 007 US3 AS2: access removed between the view and the final check is denied by that request\'s recheck; the output is recomputed without it', () => withServer(async (srv) => {
  const { o, L } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  const authority = new GithubAuthority({ instance: SCOPE, repos: [shop(A)], api: api(srv), users: [{ issuer: ISSUER, subject: 'sub-reader', login: 'reader-x', id: 501 }] });
  const ingest = { corpus: await L.corpus(T) } as unknown as Ingest;
  const items = (hooks?: WorkflowContext['hooks']) => authorized({ ingest, authority, principal: principalOf(T, ISSUER, 'sub-reader'), hooks }, ['retrieve', 'cite'], (v) => v.items.length);
  assert.equal(await items(), SUPPORTED_A.length);
  const revoke = () => srv.set(`GET ${R}/collaborators/reader-x/permission`, { status: 200, body: { permission: 'none', user: { login: 'reader-x', id: 501 } } });
  assert.equal(await items({ beforeFinalCheck: revoke }), 0, 'removed mid-request: withheld from this request\'s output');
}));

test('rate limits map to the retry contract; 403 is final and never retried', async () => {
  await withServer(async (srv) => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    const a = api(srv, { now: () => now });
    const err = async (reply: Parameters<Replay['once']>[1]) => {
      srv.once(`GET ${R}`, reply);
      try { await a.get(R); } catch (e) { return e as SourceError; }
      assert.fail('expected an error');
    };
    const r429 = await err({ status: 429, headers: { 'retry-after': '7' } });
    assert.deepEqual([r429.errorClass, r429.retryAfterMs], ['rate-limited', 7000]);
    const primary = await err({ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 30) } });
    assert.deepEqual([primary.errorClass, primary.retryAfterMs], ['rate-limited', 30_000]);
    const secondary = await err({ status: 403, body: { message: 'You have exceeded a secondary rate limit.' } });
    assert.deepEqual([secondary.errorClass, secondary.retryAfterMs], ['rate-limited', 60_000]);
    assert.equal((await err({ status: 403, body: { message: 'Resource not accessible by integration' } })).errorClass, 'forbidden');
    assert.equal((await err({ status: 503 })).errorClass, 'timeout');
  });
  await withServer(async (srv) => {
    // Worker: a 429 on one blob is retried after Retry-After; a 403 on another hides it after one call.
    const pay = blobKey(A, 'src/pay.py'), readme = blobKey(A, 'README.md');
    srv.once(pay, { status: 429, headers: { 'retry-after': '7' } });
    srv.set(readme, { status: 403, body: { message: 'Resource not accessible by integration' } });
    const { o, L, clock } = worker(connector(srv, A));
    await runJob(o, 'backfill');
    assert.ok(clock.slept[0] >= 7000, 'Retry-After is the floor');
    assert.equal(srv.requests.filter((r) => `GET ${r.path}` === pay).length, 2);
    assert.equal(srv.requests.filter((r) => `GET ${r.path}` === readme).length, 1, '403 never retried');
    assert.equal((await items(L))['1001:README.md'], undefined, 'never stored');
    assert.match(String((await L.state(T, 'coverage'))[0].reason), /forbidden/);
  });
});

test('an expired installation token is re-minted once for the same scope', () => withServer(async (srv) => {
  srv.once(`GET ${R}`, { status: 401, body: { message: 'Bad credentials' } });
  const tokens = { calls: [] as boolean[], token: async (refresh = false) => { tokens.calls.push(refresh); return TOKEN; } };
  const a = new GithubApi({ baseUrl: srv.base, tokens });
  assert.equal((await a.get<{ id: number }>(R)).id, 1001);
  assert.deepEqual(tokens.calls, [false, true]);
  srv.set(`GET ${R}`, { status: 401, body: {} });
  await assert.rejects(a.get(R), (e: unknown) => e instanceof SourceError && e.errorClass === 'forbidden');
}));

test('exclusions are listed per row: oversize returns null, binary/LFS/generated/submodule/symlink are unsupported', () => withServer(async (srv) => {
  const gh = connector(srv, A);
  const ref = (path: string): ItemRef => ({ instance: SCOPE, nativeId: `1001:${path}`, kind: 'file', parent: 'repo:1001', revision: A, authoredAt: '2026-11-02T10:00:00.000Z' });
  assert.equal(await gh.read(ref('big/data.txt')), null);
  for (const p of ['assets/logo.png', 'media/video.bin', 'src/shop_pb.py', 'vendor/lib', 'link']) {
    await assert.rejects(gh.read(ref(p)), (e: unknown) => e instanceof SourceError && e.errorClass === 'unsupported', p);
  }
  assert.equal((await gh.read(ref('bin/run.sh')))!.toString(), '#!/bin/sh\necho synthetic\n');
  // Bytes must hash to the pinned blob.
  const key = blobKey(A, 'src/pay.py');
  srv.once(key, { status: 200, body: { encoding: 'base64', content: Buffer.from('tampered\n').toString('base64') } });
  await assert.rejects(connector(srv, A).read(ref('src/pay.py')), (e: unknown) => e instanceof SourceError && e.errorClass === 'malformed');
  // A private fork is excluded by default.
  srv.set(`GET ${R}`, { status: 200, body: { id: 1001, fork: true, private: true, default_branch: 'main' } });
  const fork = connector(srv, A);
  assert.deepEqual((await fork.discover(SCOPE)).entries, []);
  assert.deepEqual(fork.excluded.map((e) => e.reason), ['private-fork']);
}));

test('selected repositories only: other repositories, instances and unsafe paths are refused without a request', () => withServer(async (srv) => {
  const gh = connector(srv, A);
  const before = srv.requests.length;
  const base: ItemRef = { instance: SCOPE, nativeId: '2002:x.py', kind: 'file', parent: 'repo:2002', revision: A, authoredAt: '2026-11-02T10:00:00.000Z' };
  for (const ref of [base, { ...base, instance: 'gh-other', nativeId: '1001:x.py', parent: 'repo:1001' }, { ...base, nativeId: '1001:x.py', parent: 'repo:2002' }]) {
    await assert.rejects(gh.read(ref), (e: unknown) => e instanceof SourceError && e.errorClass === 'forbidden');
  }
  await assert.rejects(gh.read({ ...base, nativeId: '1001:../x.py', parent: 'repo:1001' }), (e: unknown) => e instanceof SourceError && e.errorClass === 'malformed');
  await assert.rejects(gh.discover('gh-other'), (e: unknown) => e instanceof SourceError && e.errorClass === 'not-found');
  assert.equal(srv.requests.length, before);
  assert.throws(() => new GithubConnector({ instance: SCOPE, repos: [{ ...shop(), pin: 'main' }], api: api(srv) }), /invalid repository/);
}));

test('without a pin the default branch head is resolved once and carried in the cursor; merges and capped file lists are partial', () => withServer(async (srv) => {
  const gh = connector(srv, undefined, { pageSize: 2 });
  const p1 = await gh.discover(SCOPE);
  assert.ok(p1.entries.every((r) => r.revision === B));
  assert.match(p1.next!, new RegExp(`\\|${B}$`));
  // A merge commit or a capped file list makes the change page partial.
  const commitB = recorded.responses[`GET ${R}/commits/${B}`].body as { parents: { sha: string }[] };
  srv.set(`GET ${R}/commits/${B}`, { status: 200, body: { ...commitB, parents: [...commitB.parents, { sha: A }] } });
  assert.equal((await connector(srv, B).changes(SCOPE, '2026-11-20T09:58:00.000Z')).completeness, 'partial');
  const files = Array.from({ length: 300 }, (_, i) => ({ filename: `gen/f${i}.py`, status: 'added' }));
  srv.set(`GET ${R}/commits/${B}`, { status: 200, body: { ...commitB, files } });
  assert.equal((await connector(srv, B).changes(SCOPE, '2026-11-20T09:58:00.000Z')).completeness, 'partial', 'capped file list');
}));

test('read-only HTTP: GET only, allowlisted hosts, TLS off loopback, no off-host redirects, explicit timeout', () => withServer(async (srv) => {
  // A full backfill, incremental, reconcile and an access check issue only GET.
  const { o } = worker(connector(srv, A));
  await runJob(o, 'backfill');
  await runJob({ ...o, connector: connector(srv, B) }, 'incremental');
  await runJob({ ...o, connector: connector(srv, B) }, 'reconcile');
  const authority = new GithubAuthority({ instance: SCOPE, repos: [shop(A)], api: api(srv), users: [{ issuer: ISSUER, subject: 's', login: 'reader-x', id: 501 }] });
  assert.equal(await authority.check(principalOf(T, ISSUER, 's'), { instance: SCOPE, scope: '1001', nativeId: '1001:a.py', revision: A, isCurrent: true }, 'retrieve', {}), 'allow');
  assert.ok(srv.requests.length > 20);
  assert.deepEqual([...new Set(srv.requests.map((r) => r.method))], ['GET'], 'zero write operations in the source operation log');
  assert.ok(srv.requests.every((r) => r.auth === `Bearer ${TOKEN}`));

  const host = new URL(srv.base).host;
  const http = new ReadOnlyHttp({ allowedHosts: [host], timeoutMs: 300 });
  const n = srv.requests.length;
  await assert.rejects(http.request('POST' as 'GET', `${srv.base}${R}`), /refuses POST/);
  await assert.rejects(http.request('GET', `http://api.x.test${R}`), (e: unknown) => e instanceof SourceError && e.errorClass === 'forbidden');
  await assert.rejects(new ReadOnlyHttp({ allowedHosts: ['ghe.x.test'] }).request('GET', 'http://ghe.x.test/api/v3'), (e: unknown) => e instanceof SourceError && e.errorClass === 'forbidden');
  assert.equal(srv.requests.length, n, 'refused before sending');
  srv.once(`GET ${R}`, { status: 302, headers: { location: 'https://evil.x.test/steal' } });
  await assert.rejects(http.request('GET', `${srv.base}${R}`), (e: unknown) => e instanceof SourceError && e.errorClass === 'forbidden');
  srv.once(`GET ${R}`, { status: 301, headers: { location: `${R}/../shop` } });
  assert.equal((await http.request('GET', `${srv.base}${R}`)).status, 200, 'same-host redirect followed');
  srv.once(`GET ${R}`, { status: 200, hang: true });
  await assert.rejects(http.request('GET', `${srv.base}${R}`), (e: unknown) => e instanceof SourceError && e.errorClass === 'timeout');
  assert.equal(new GithubApi({ tokens: { token: async () => TOKEN } }).http instanceof ReadOnlyHttp, true);
}));

test('code facts: fetched blobs are materialized without checkout and indexed by Proofmesh with execution disabled', () => withServer(async (srv) => {
  const work = mkdtempSync(join(tmpdir(), 'archintel-gh-pm-'));
  const gh = connector(srv, A);
  const m = await materialize(gh, SCOPE, 1001, join(work, 'shop'));
  assert.equal(m.upstream, A);
  const local = git(join(work, 'shop'), ['ls-tree', '-r', m.commit]).toString().trim().split('\n').map((l) => { const [meta, path] = l.split('\t'); return [path, meta.split(' ')[2]]; });
  const upstream = new Map(fullTree(A).map((e) => [e.path, e.sha]));
  assert.deepEqual(local.map(([p]) => p), SUPPORTED_A.map((id) => id.slice(5)).sort());
  for (const [path, sha] of local) assert.equal(sha, upstream.get(path), `blob ${path} equals GitHub's`);
  const snap = extractCommit(join(work, 'shop'), m.commit, join(work, 'pm'), 'shop');
  assert.equal(snap.commit, m.commit);
  assert.ok(Object.keys(snap.files).includes('src/pay.py'));
}));
