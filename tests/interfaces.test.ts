// Feature 015 (R11): one typed service behind CLI, local HTTP and read-only MCP. T14 parity, T07 and
// T13 through each client, principal only from a verified token, operator functions unreachable.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import { AUDIENCE, ISSUER, mint } from '../fixtures/checkout/idp/idp.ts';
import { FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { httpServer, type HttpLimits } from '../src/interfaces/http.ts';
import { mcpServer } from '../src/interfaces/mcp.ts';
import { runRecord, type Ledger } from '../src/ledger/port.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { SYSTEM_PARTITION } from '../src/policy/audit.ts';
import { createService, OPERATIONS, type Service, type ServiceDeps } from '../src/service.ts';
import { stableStringify } from '../src/util.ts';
import { compareSnapshots, type CompareRequest } from '../src/workflows/compare.ts';
import { resolveCitation, type WorkflowContext } from '../src/workflows/run.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const JWKS_FILE = fixturePath('checkout', 'idp', 'jwks.json');
const AUTHORITY_FILE = fixturePath('checkout', 'authority.json');
const PLUGIN = join(import.meta.dirname, '..', 'integrations', 'claude-code');
const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-if-'));
const cfg = () => loadJson<AuthorityConfig>(AUTHORITY_FILE);
const now = () => Math.floor(Date.now() / 1000);
const token = (sub: string, over: Record<string, unknown> = {}) => mint({ iss: ISSUER, aud: AUDIENCE, sub, iat: now(), exp: now() + 300, ...over });
const REVIEWER = token('sub-0001'), SRE = token('sub-0002');
const trust = () => [{ issuer: ISSUER, tenant: 't1', audience: AUDIENCE, jwks: loadJson<ServiceDeps['trust'][number]['jwks']>(JWKS_FILE) }];
const { questions } = loadJson<{ questions: { id: string; query: string }[] }>(fixturePath('checkout', 'questions.json'));
const OPS = Object.keys(OPERATIONS).sort();
const HIDDEN = /wiki-a\/99\b|reconciler/i;

type Answer = { ok: boolean; body: any };
interface Client { name: string; call(op: string, input: unknown): Promise<Answer>; close(): Promise<void> }

const json = (v: unknown) => JSON.parse(stableStringify(v));

function viaService(svc: Service, tok: string): Client {
  return {
    name: 'service', close: async () => {},
    async call(op, input) {
      try { return { ok: true, body: json(await svc[op as keyof Service](tok, input as never)) }; } catch (e: any) { return { ok: false, body: { code: e.code, message: e.message } }; }
    },
  };
}

async function viaHttp(svc: Service, tok: string, limits?: HttpLimits): Promise<Client & { port: number }> {
  const server = httpServer(svc, limits);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { name: 'http', port, close: () => new Promise((r) => server.close(() => r())), call: (op, input) => post(port, op, tok, input) };
}

async function post(port: number, op: string, tok: string, input: unknown): Promise<Answer> {
  const r = await fetch(`http://127.0.0.1:${port}/v1/${op}`, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const j = await r.json();
  return r.ok ? { ok: true, body: j } : { ok: false, body: { ...j.error, status: r.status } };
}

/** JSON-RPC client over a pair of streams (in-process or a child's stdio). */
function rpcOver(input: Writable, output: Readable) {
  const pending = new Map<number, (m: any) => void>();
  let id = 0;
  createInterface({ input: output }).on('line', (l) => { const m = JSON.parse(l); pending.get(m.id)?.(m); pending.delete(m.id); });
  const rpc = (method: string, params?: unknown): Promise<any> => new Promise((res) => {
    const i = ++id;
    pending.set(i, res);
    input.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n');
  });
  const call = async (op: string, args: unknown): Promise<Answer> => {
    const m = await rpc('tools/call', { name: op, arguments: args });
    const body = JSON.parse(m.result.content[0].text);
    return m.result.isError ? { ok: false, body: body.error } : { ok: true, body };
  };
  return { rpc, call };
}

function viaMcp(svc: Service, tok: string): Client & { rpc: (method: string, params?: unknown) => Promise<any> } {
  const input = new PassThrough(), output = new PassThrough();
  const done = mcpServer(svc, tok, input, output);
  return { name: 'mcp', ...rpcOver(input, output), close: async () => { input.end(); await done; } };
}

const strip = (a: Answer) => (a.ok ? a : { ok: false, body: { code: a.body.code, message: a.body.message } });

let run: FixtureRun, absent: FixtureRun;
before(async () => { [run, absent] = await Promise.all([ingestFixture(), ingestFixture(undefined, { omitPages: ['99'] })]); });
after(async () => { await run.cleanup(); await absent.cleanup(); });

const svcOf = (r: FixtureRun, authority = new FixtureAuthority(cfg()), hooks?: ServiceDeps['hooks'], ledger: Ledger = r.ledger) =>
  createService({ ledger, authority, trust: trust(), auditKey: 'test-key', hooks });
const allClients = async (svc: Service, tok: string) => [viaService(svc, tok), await viaHttp(svc, tok), viaMcp(svc, tok)];

/** A valid request for each operation, as the reviewer could make it. */
async function requests(c: Client): Promise<Record<string, unknown>> {
  const draft = await c.call('draftPacket', {});
  const hit = (await c.call('queryEvidence', { concern: 'settlement' })).body.hits[0];
  return {
    queryEvidence: { concern: 'settlement checkout' },
    impactPaths: { entityId: 'api:settlement-v1', direction: 'in' },
    compareSnapshots: { baselineId: draft.body.baseline.id, targetId: draft.body.target.id, scope: 'component:checkout' },
    draftPacket: {},
    resolveCitation: { opaqueHandle: hit.spanHandle, purpose: 'cite' },
    checkRules: { path: 'checkout/pay.py' },
  };
}

describe('FR-001 / FR-003 the typed service', () => {
  test('exposes exactly the six gated operations; every answer carries the envelope', async () => {
    assert.deepEqual(OPS, ['checkRules', 'compareSnapshots', 'draftPacket', 'impactPaths', 'queryEvidence', 'resolveCitation']);
    const c = viaService(svcOf(run), REVIEWER);
    const reqs = await requests(c);
    for (const op of OPS) {
      const a = await c.call(op, reqs[op]);
      assert.ok(a.ok, `${op}: ${JSON.stringify(a.body)}`);
      assert.equal(a.body.schemaVersion, '1', op);
      assert.equal(a.body.asOf, run.ingest.scenario.asOf, op);
      assert.match(a.body.requestId, /^req_/, op);
      assert.ok(['supported', 'partial', 'unsupported', 'unavailable'].includes(a.body.coverage), op);
      assert.equal(typeof a.body.partial, 'boolean', op);
    }
    assert.equal(reqs.draftPacket && (await c.call('draftPacket', {})).body.reviewRequired, true);
  });

  test('#152 checkRules: rule statuses for a path, through the caller\'s authorized view', async () => {
    const c = viaService(svcOf(run), REVIEWER);
    const pay = await c.call('checkRules', { path: 'checkout/pay.py' });
    assert.ok(pay.ok, JSON.stringify(pay.body));
    assert.deepEqual(pay.body.rules.map((x: { status: string; due: boolean; paths: string[] }) => [x.status, x.due, x.paths]), [['aspirational', false, ['checkout/**/*']]]);
    assert.ok(pay.body.rules[0].evidence.length >= 2 && pay.body.rules[0].why?.text, 'evidence handles and the reason');
    assert.deepEqual((await c.call('checkRules', { path: 'settlement/app.py' })).body.rules, [], 'a path no rule governs');
    assert.equal((await c.call('checkRules', {})).body.rules.length, 1, 'without a path, every visible rule');
    assert.equal((await c.call('checkRules', { principal: 'sre' })).ok, false, 'no caller-supplied identity');
  });

  test('every request appends a private-text-free audit trail', async () => {
    const before = (await run.ledger.audit('t1')).length;
    await viaService(svcOf(run), REVIEWER).call('queryEvidence', { concern: 'ledger-reconciler settlement' });
    const added = (await run.ledger.audit('t1')).slice(before);
    assert.equal(added.at(-1)!.operation, 'queryEvidence');
    assert.equal(added.at(-1)!.gate, 'pass');
    assert.ok(added.some((e) => e.operation === 'decide'));
    assert.doesNotMatch(JSON.stringify(added), /reconciler|settlement|sub-000/i);
  });
});

describe('T14 parity: CLI, HTTP and MCP give the same answer', () => {
  test('in process: all six operations answer identically through service, HTTP and MCP', async () => {
    const clients = await allClients(svcOf(run), REVIEWER);
    try {
      const reqs = await requests(clients[0]);
      for (const op of OPS) {
        const [a, ...rest] = await Promise.all(clients.map((c) => c.call(op, reqs[op])));
        assert.ok(a.ok, op);
        for (const [i, b] of rest.entries()) assert.deepEqual(b, a, `${op} via ${clients[i + 1].name}`);
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });

  test('spawned: archintel query/review vs serve vs mcp: same evidence, same packet bytes, same audited decisions', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    const L = new LocalLedger(ledger);
    await L.write('t1', run.produced.corpus, runRecord(run.produced));
    await L.close();
    writeFileSync(join(dir, 'token.jwt'), REVIEWER);
    const env = { ...process.env, ARCHINTEL_AUDIT_KEY: 'parity-key' };
    const base = ['--ledger', ledger, '--authority', AUTHORITY_FILE];
    const concern = 'settlement checkout';

    const q = spawnSync(process.execPath, [CLI, 'query', ...base, '--principal', 'reviewer', '--concern', concern], { encoding: 'utf8', env });
    assert.equal(q.status, 0, q.stderr);
    const r = spawnSync(process.execPath, [CLI, 'review', ...base, '--token', join(dir, 'token.jwt'), '--jwks', JWKS_FILE, '--out', join(dir, 'cli')], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    const cliFiles = Object.fromEntries(readdirSync(join(dir, 'cli')).filter((n) => !n.startsWith('.')).map((n) => [n, readFileSync(join(dir, 'cli', n), 'utf8')]));

    const serve = spawn(process.execPath, [CLI, 'serve', ...base, '--jwks', JWKS_FILE, '--port', '0'], { env });
    const mcp = spawn(process.execPath, [CLI, 'mcp', ...base, '--jwks', JWKS_FILE, '--token-file', join(dir, 'token.jwt')], { env });
    try {
      const [line] = await once(createInterface({ input: serve.stdout }), 'line') as [string];
      const url = /^listening on (http:\/\/127\.0\.0\.1:(\d+))$/.exec(line);
      assert.ok(url, `serve binds loopback: ${line}`);
      const port = Number(url[2]);
      const m = rpcOver(mcp.stdin, mcp.stdout);
      const init = await m.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      assert.equal(init.result.serverInfo.name, 'archintel');
      assert.deepEqual(init.result.capabilities, { tools: {} });

      const viaCli = JSON.parse(q.stdout);
      assert.deepEqual((await post(port, 'queryEvidence', REVIEWER, { concern })).body, viaCli);
      assert.deepEqual((await m.call('queryEvidence', { concern })).body, viaCli);
      assert.deepEqual((await post(port, 'draftPacket', REVIEWER, {})).body.files, cliFiles);
      assert.deepEqual((await m.call('draftPacket', {})).body.files, cliFiles);
    } finally {
      serve.kill('SIGTERM');
      mcp.stdin.end();
      await Promise.all([once(serve, 'exit'), once(mcp, 'exit')]);
    }
    assert.equal(mcp.exitCode, 0);

    // Policy decisions: each packet request asked the authority the same questions with the same answers.
    const audit = await new LocalLedger(ledger).audit('t1');
    const byRequest = Map.groupBy(audit, (e) => e.requestId);
    const decisions = (operation: string) => [...byRequest.values()].filter((es) => es.at(-1)!.operation === operation)
      .map((es) => es.filter((e) => e.operation === 'decide').map((e) => [e.principal, e.item, e.purpose, e.gate, e.epoch]));
    const [cliDecisions] = decisions('review');
    assert.ok(cliDecisions.length > 0);
    assert.deepEqual(decisions('draftPacket'), [cliDecisions, cliDecisions]);
  });
});

describe('FR-002 principal only from the verified token', () => {
  test('principal, tenant or any unknown field in the request is rejected by every client', async () => {
    const clients = await allClients(svcOf(run), REVIEWER);
    try {
      for (const c of clients) for (const extra of [{ principal: 'sre' }, { tenant: 't2' }, { subject: 'sub-0002' }]) {
        const a = await c.call('queryEvidence', { concern: 'reconciler', ...extra });
        assert.deepEqual(strip(a), { ok: false, body: { code: 'BAD_REQUEST', message: `The request is not valid: unknown field "${Object.keys(extra)[0]}".` } }, c.name);
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });

  test('BAD_REQUEST names the first offending field and why, never the value, on every client', async () => {
    const evil = '<script>'.repeat(200);
    const cases: [string, unknown, string][] = [
      ['resolveCitation', { handle: evil, purpose: 'cite' }, 'unknown field "handle".'],
      ['impactPaths', { entityId: 'api:settlement-v1' }, 'field "direction" is required.'],
      ['impactPaths', { entityId: 'api:settlement-v1', direction: evil }, 'field "direction" must be one of in, out.'],
      ['impactPaths', { entityId: 'api:settlement-v1', direction: 'in', maxHops: 1.5 }, 'field "maxHops" must be an integer.'],
      ['queryEvidence', { concern: 'x'.repeat(1025) }, 'field "concern" must be a string of at most 1024 characters.'],
      ['compareSnapshots', { scope: 'component:checkout' }, 'field "baselineId" is required.'],
      ['queryEvidence', evil, 'the body must be a JSON object.'],
      ['queryEvidence', [evil], 'the body must be a JSON object.'],
    ];
    const clients = await allClients(svcOf(run), REVIEWER);
    try {
      for (const c of clients) for (const [op, input, why] of cases) {
        const a = await c.call(op, input);
        assert.deepEqual(strip(a), { ok: false, body: { code: 'BAD_REQUEST', message: `The request is not valid: ${why}` } }, `${c.name} ${op} ${why}`);
        if (c.name === 'http') assert.equal(a.body.status, 400);
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });

  test('the token decides what is visible: reviewer does not see the restricted page, sre does', async () => {
    const svc = svcOf(run);
    for (const [tok, sees] of [[REVIEWER, false], [SRE, true]] as const) {
      const clients = await allClients(svc, tok);
      try {
        for (const c of clients) assert.equal(HIDDEN.test(JSON.stringify((await c.call('queryEvidence', { concern: 'ledger-reconciler owned by team-finance' })).body)), sees, c.name);
      } finally { await Promise.all(clients.map((c) => c.close())); }
    }
  });

  test('a missing, expired, unsigned or foreign token gets one identical answer and touches no ledger', async () => {
    const touched: string[] = [];
    const spy = new Proxy(run.ledger, { get: (t, k) => {
      const v = (t as any)[k];
      if (typeof v !== 'function') { touched.push(String(k)); return v; }
      return (...args: unknown[]) => { touched.push(`${String(k)}(${args[0]})`); return v.apply(t, args); };
    } });
    const rejected = (await run.ledger.audit(SYSTEM_PARTITION)).length;
    const svc = svcOf(run, undefined, undefined, spy);
    const http = await viaHttp(svc, REVIEWER);
    const bad = ['', 'garbage', token('sub-0001', { exp: now() - 3600 }), REVIEWER.replace(/\.[^.]*$/, '.'), token('sub-0001', { aud: 'other' })];
    try {
      const seen = new Set<string>();
      for (const t of bad) {
        for (const c of [viaService(svc, t), viaMcp(svc, t)]) { seen.add(JSON.stringify((await c.call('queryEvidence', { concern: 'x' })).body)); await c.close(); }
        const a = await post(http.port, 'queryEvidence', t, { concern: 'x' });
        assert.equal(a.body.status, 401);
        seen.add(JSON.stringify({ code: a.body.code, message: a.body.message }));
      }
      assert.deepEqual([...seen], [JSON.stringify({ code: 'UNAUTHENTICATED', message: 'The request could not be authenticated.' })]);
      // #28: the only ledger use is the tenant-less audit of each rejection; no tenant is read or written.
      assert.deepEqual([...new Set(touched)], [`appendAudit(${SYSTEM_PARTITION})`]);
      const trail = (await run.ledger.audit(SYSTEM_PARTITION)).slice(rejected);
      assert.equal(trail.length, touched.length);
      assert.ok(trail.every((e) => e.operation === 'authenticate' && e.gate === 'fail' && /^TOKEN_[A-Z]+$/.test(e.errorClass!) && e.principal === null));
    } finally { await http.close(); }
  });
});

describe('T13 through each client: hidden present vs absent', () => {
  test('evidence and paths are identical with the hidden page present or absent', async () => {
    const [present, without] = await Promise.all([allClients(svcOf(run), REVIEWER), allClients(svcOf(absent), REVIEWER)]);
    try {
      for (const [i, c] of present.entries()) {
        for (const q of questions) assert.deepEqual(await c.call('queryEvidence', { concern: q.id, query: q.query }), await without[i].call('queryEvidence', { concern: q.id, query: q.query }), `${c.name} ${q.id}`);
        for (const direction of ['in', 'out']) {
          const req = { entityId: 'api:settlement-v1', direction };
          assert.deepEqual(await c.call('impactPaths', req), await without[i].call('impactPaths', req), `${c.name} paths ${direction}`);
        }
        const sql = { concern: 'x', query: "select * from span; drop table audit_event" };
        assert.deepEqual(await c.call('queryEvidence', sql), await without[i].call('queryEvidence', sql), 'query text is only text');
      }
    } finally { await Promise.all([...present, ...without].map((c) => c.close())); }
  });

  test('a hidden citation handle and a nonexistent one get the same answer; only the audit tells them apart', async () => {
    const page99 = run.ingest.corpus.items.find((i) => i.nativeId === '99')!;
    const hidden = run.ingest.corpus.spans.find((s) => s.revisionId === page99.currentRevision)!.id;
    const [present, without] = await Promise.all([allClients(svcOf(run), REVIEWER), allClients(svcOf(absent), REVIEWER)]);
    try {
      const answers = new Set<string>();
      for (const c of [...present, ...without]) for (const h of [hidden, 'span_0000000000000000']) answers.add(JSON.stringify(strip(await c.call('resolveCitation', { opaqueHandle: h, purpose: 'cite' }))));
      assert.deepEqual([...answers], [JSON.stringify({ ok: false, body: { code: 'NOT_FOUND', message: 'The requested citation is not available to this requester.' } })]);
    } finally { await Promise.all([...present, ...without].map((c) => c.close())); }
    const gates = async (h: string) => {
      const n = (await run.ledger.audit('t1')).length;
      await viaService(svcOf(run), REVIEWER).call('resolveCitation', { opaqueHandle: h, purpose: 'cite' });
      return (await run.ledger.audit('t1')).slice(n).map((e) => `${e.operation}:${e.gate}`);
    };
    assert.deepEqual(await gates(hidden), ['decide:deny', 'resolveCitation:fail']);
    assert.deepEqual(await gates('span_0000000000000000'), ['lookup:absent', 'resolveCitation:fail']);
    // Control: the sre may resolve it, for retrieve and cite only (history and export are separate purposes).
    const sre = await viaService(svcOf(run), SRE).call('resolveCitation', { opaqueHandle: hidden, purpose: 'cite' });
    assert.ok(sre.ok && sre.body.locator.startsWith('resolver:wiki-a/99'), JSON.stringify(sre.body));
  });
});

describe('T07 through each client: revocation and outage', () => {
  test('a grant revoked between requests is gone from the next answer', async () => {
    const page99 = run.ingest.corpus.items.find((i) => i.nativeId === '99')!;
    const handle = run.ingest.corpus.spans.find((s) => s.revisionId === page99.currentRevision)!.id;
    for (const make of [viaService, viaHttp, viaMcp] as const) {
      const a = new FixtureAuthority(cfg());
      const c = await make(svcOf(run, a), SRE);
      try {
        const ask = () => c.call('queryEvidence', { concern: 'ledger-reconciler owned by team-finance' });
        assert.match(JSON.stringify((await ask()).body), HIDDEN, c.name);
        assert.equal((await c.call('resolveCitation', { opaqueHandle: handle, purpose: 'retrieve' })).ok, true);
        a.revokeGroup('sre', 'sre-private');
        assert.doesNotMatch(JSON.stringify((await ask()).body), HIDDEN, c.name);
        assert.equal(strip(await c.call('resolveCitation', { opaqueHandle: handle, purpose: 'retrieve' })).body.code, 'NOT_FOUND');
      } finally { await c.close(); }
    }
  });

  test('a grant revoked after retrieval but before render never reaches the packet', async () => {
    for (const make of [viaService, viaHttp, viaMcp] as const) {
      const a = new FixtureAuthority(cfg());
      const c = await make(svcOf(run, a, { beforeFinalCheck: () => a.revokeGroup('sre', 'sre-private') }), SRE);
      try {
        const d = await c.call('draftPacket', {});
        assert.ok(d.ok, c.name);
        assert.doesNotMatch(JSON.stringify(d.body), HIDDEN, c.name);
        assert.ok(d.body.policyEpoch > 1);
      } finally { await c.close(); }
    }
  });

  test('a source outage yields no content and a generic failure, never cached grants', async () => {
    const a = new FixtureAuthority(cfg());
    a.offline = true;
    const clients = await allClients(svcOf(run, a), SRE);
    try {
      for (const c of clients) {
        const q = await c.call('queryEvidence', { concern: 'settlement' });
        assert.deepEqual([q.body.hits, q.body.coverage], [[], 'unsupported'], c.name);
        assert.deepEqual(strip(await c.call('draftPacket', {})).body, { code: 'POLICY_BLOCK', message: 'No evidence is available to this requester for export.' });
        assert.equal(strip(await c.call('resolveCitation', { opaqueHandle: run.ingest.corpus.spans[0].id, purpose: 'cite' })).body.code, 'NOT_FOUND');
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });
});

describe('#40 compareSnapshots and resolveCitation run the feature 012 workflows', () => {
  const snaps = (r: FixtureRun) => {
    const s = r.ingest.corpus.snapshots;
    return { baselineId: s.find((x) => x.scope === 'git-a/shop')!.id, targetId: s.find((x) => x.label.endsWith('page 81 v7'))!.id, p99: s.find((x) => x.scope === 'wiki-a/99')!.id };
  };
  const wctx = (r: FixtureRun, who = 'reviewer', authority = new FixtureAuthority(cfg())): WorkflowContext => ({ ingest: r.ingest, authority, principal: r.authority.principal(who) });
  const req = (r: FixtureRun, over: Partial<CompareRequest> = {}) => ({ baselineId: snaps(r).baselineId, targetId: snaps(r).targetId, scope: 'component:checkout', ...over });
  const workflowError = async (f: () => unknown) => { try { await f(); } catch (e: any) { return { code: e.code, message: e.message }; } assert.fail('no error'); };

  test('every client answers exactly as the workflow does; mappingVersion defaults to the ingest\'s', async () => {
    const clients = await allClients(svcOf(run), REVIEWER);
    try {
      const want = json(await compareSnapshots(wctx(run), { ...req(run), mappingVersion: run.ingest.versions.mappings }));
      const cite = json(await resolveCitation(wctx(run), { opaqueHandle: want.cited[0], purpose: 'cite' }));
      for (const c of clients) {
        assert.deepEqual((await c.call('compareSnapshots', req(run))).body, want, c.name);
        assert.deepEqual((await c.call('compareSnapshots', { ...req(run), mappingVersion: run.ingest.versions.mappings })).body, want, c.name);
        const a = await c.call('resolveCitation', { opaqueHandle: want.cited[0], purpose: 'cite' });
        assert.ok(a.ok, c.name);
        assert.deepEqual({ ...a.body, ...cite }, a.body, `${c.name}: the workflow's citation plus the envelope`);
        assert.equal(a.body.schemaVersion, '1');
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });

  test('SCOPE_MISMATCH, AMBIGUOUS_MAPPING and NOT_FOUND (hidden ≡ absent snapshot) through every client', async () => {
    const cases: Partial<CompareRequest>[] = [
      { scope: 'api:settlement-v1' }, { scope: 'component:nope' }, { mappingVersion: 'someone@2020-01-01' },
      { targetId: snaps(run).p99 }, { targetId: 'snap_0000000000000000' },
    ];
    const clients = await allClients(svcOf(run), REVIEWER);
    try {
      for (const over of cases) {
        const want = await workflowError(() => compareSnapshots(wctx(run), { mappingVersion: run.ingest.versions.mappings, ...req(run, over) }));
        assert.notEqual(want.code, 'INTERNAL');
        for (const c of clients) {
          const a = await c.call('compareSnapshots', req(run, over));
          assert.deepEqual(strip(a), { ok: false, body: want }, `${c.name} ${JSON.stringify(over)}`);
          if (c.name === 'http') assert.equal(a.body.status, want.code === 'NOT_FOUND' ? 404 : 409);
        }
      }
    } finally { await Promise.all(clients.map((c) => c.close())); }
  });

  test('PARTIAL through every client: partial coverage is never compared as absent', async () => {
    const dir = join(tmp(), 'fx');
    cpSync(fixturePath('checkout'), dir, { recursive: true });
    const page = join(dir, 'wiki/pages/81/7.md');
    writeFileSync(page, readFileSync(page, 'utf8').replace('Target date: 2027-Q1.', 'Checkout should perhaps retry on failure.\nTarget date: 2027-Q1.'));
    const r = await ingestFixture(dir);
    const clients = await allClients(svcOf(r), REVIEWER);
    try {
      for (const c of clients) assert.equal(strip(await c.call('compareSnapshots', req(r))).body.code, 'PARTIAL', c.name);
    } finally { await Promise.all(clients.map((c) => c.close())); await r.cleanup(); }
  });

  test('compareSnapshots rechecks every view revision before output: a grant revoked mid-request is not used', async () => {
    let checks = 0;
    const a = new FixtureAuthority(cfg());
    const late = await viaService(svcOf(run, a, { beforeFinalCheck: () => { checks++; a.revokeGroup('sre', 'sre-private'); } }), SRE).call('compareSnapshots', req(run));
    const revoked = new FixtureAuthority(cfg());
    revoked.revokeGroup('sre', 'sre-private');
    assert.ok(checks > 1, 'rebuilt after the recheck failed');
    assert.deepEqual(late, await viaService(svcOf(run, revoked), SRE).call('compareSnapshots', req(run)));
  });

  test('the MCP tool schema matches the service input: scope required, mappingVersion optional', async () => {
    const m = viaMcp(svcOf(run), REVIEWER);
    try {
      const tool = (await m.rpc('tools/list')).result.tools.find((t: any) => t.name === 'compareSnapshots');
      assert.deepEqual(tool.inputSchema.required, ['baselineId', 'targetId', 'scope']);
      assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['baselineId', 'mappingVersion', 'scope', 'targetId']);
      assert.equal(strip(await m.call('compareSnapshots', { baselineId: snaps(run).baselineId, targetId: snaps(run).targetId })).body.code, 'BAD_REQUEST');
    } finally { await m.close(); }
  });
});

describe('US2 operator functions are not reachable from query clients', () => {
  test('HTTP: migrate, ingest, sync, SQL or admin routes answer exactly like any unknown route', async () => {
    const http = await viaHttp(svcOf(run), REVIEWER);
    try {
      const raw = async (method: string, path: string) => {
        const r = await fetch(`http://127.0.0.1:${http.port}${path}`, { method, headers: { authorization: `Bearer ${REVIEWER}`, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
        return JSON.stringify([r.status, await r.json()]);
      };
      const expected = await raw('POST', '/v1/nope');
      assert.equal(JSON.parse(expected)[0], 404);
      for (const p of ['/v1/migrate', '/v1/ingest-fixture', '/v1/ingestFixture', '/v1/sync', '/v1/sql', '/v1/admin', '/v1/catalog', '/', '/v1/queryEvidence/x', '/v1/constructor', '/v1/__proto__']) assert.equal(await raw('POST', p), expected, p);
      assert.equal(await raw('GET', '/v1/queryEvidence'), expected);
    } finally { await http.close(); }
  });

  test('MCP: tools/list is exactly the five read-only operations; anything else is an unknown tool', async () => {
    const m = viaMcp(svcOf(run), REVIEWER);
    try {
      const { result } = await m.rpc('tools/list');
      assert.deepEqual(result.tools.map((t: any) => t.name).sort(), OPS);
      for (const t of result.tools) {
        assert.equal(t.annotations.readOnlyHint, true);
        assert.equal(t.inputSchema.additionalProperties, false);
        assert.ok(!('principal' in t.inputSchema.properties) && !('tenant' in t.inputSchema.properties));
      }
      const unknown = (await m.rpc('tools/call', { name: 'nope', arguments: {} })).error;
      assert.equal(unknown.code, -32602);
      for (const name of ['migrate', 'ingest-fixture', 'sync', 'sql', 'constructor']) assert.deepEqual((await m.rpc('tools/call', { name, arguments: {} })).error, unknown, name);
      assert.equal((await m.rpc('resources/list')).error.code, -32601);
      assert.deepEqual((await m.rpc('ping')).result, {});
    } finally { await m.close(); }
  });
});

describe('HTTP hardening', () => {
  test('request size, media type and time limits; no CORS', async () => {
    const slow = new Proxy(run.ledger, { get: (t, k) => k === 'run' ? async (...a: [string]) => { await new Promise((r) => setTimeout(r, 300)); return t.run(...a); } : (t as any)[k].bind(t) });
    const http = await viaHttp(svcOf(run, undefined, undefined, slow), REVIEWER, { maxBodyBytes: 1024, timeoutMs: 100 });
    const req = (init: RequestInit) => fetch(`http://127.0.0.1:${http.port}/v1/queryEvidence`, { method: 'POST', ...init, headers: { authorization: `Bearer ${REVIEWER}`, 'content-type': 'application/json', ...init.headers } });
    try {
      const big = await req({ body: JSON.stringify({ concern: 'x'.repeat(4096) }) });
      assert.deepEqual([big.status, (await big.json()).error.code], [413, 'TOO_LARGE']);
      const text = await req({ body: '{"concern":"x"}', headers: { 'content-type': 'text/plain' } });
      assert.deepEqual([text.status, (await text.json()).error.code], [415, 'UNSUPPORTED_MEDIA_TYPE']);
      const bad = await req({ body: '{' });
      assert.deepEqual([bad.status, (await bad.json()).error], [400, { code: 'BAD_REQUEST', message: 'The request is not valid: the body is not JSON.' }]);
      const late = await req({ body: '{"concern":"x"}' });
      assert.deepEqual([late.status, late.headers.get('retry-after'), (await late.json()).error.code], [503, '1', 'TIMEOUT']);
      const pre = await fetch(`http://127.0.0.1:${http.port}/v1/queryEvidence`, { method: 'OPTIONS', headers: { origin: 'https://evil.x.test', 'access-control-request-method': 'POST' } });
      await pre.arrayBuffer();
      for (const r of [big, text, bad, late, pre]) assert.ok(![...r.headers.keys()].some((h) => h.startsWith('access-control-')), 'no CORS headers');
      assert.equal(pre.status, 404);
      assert.equal(big.headers.get('cache-control'), 'no-store');
    } finally { await http.close(); }
  });
});

describe('CLI entry points', () => {
  test('archintel mcp refuses to start with an invalid token, before reading any request', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'ledger')); // an existing ledger: a missing one is LEDGER_MISSING (#106)
    writeFileSync(join(dir, 'token.jwt'), token('sub-0001', { exp: now() - 3600 }));
    const r = spawnSync(process.execPath, [CLI, 'mcp', '--ledger', join(dir, 'ledger'), '--authority', AUTHORITY_FILE, '--jwks', JWKS_FILE, '--token-file', join(dir, 'token.jwt')], { encoding: 'utf8', input: '' });
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'archintel: UNAUTHENTICATED: The request could not be authenticated.\n');
    assert.equal(r.stdout, '');
    // #28: the ledger holds only the tenant-less record of the rejection.
    assert.deepEqual(readdirSync(join(dir, 'ledger')).filter((n) => n.endsWith('.db')), [`${SYSTEM_PARTITION}.db`]);
  });

  test('serve and mcp need a ledger, an authority and a key set', () => {
    for (const args of [['serve'], ['serve', '--ledger', 'x'], ['mcp', '--ledger', 'x', '--authority', AUTHORITY_FILE], ['serve', '--ledger', 'x', '--authority', AUTHORITY_FILE, '--jwks', JWKS_FILE, '--port', 'abc']]) {
      assert.equal(spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' }).status, 2, args.join(' '));
    }
  });
});

describe('FR-004 Claude Code plugin is a thin, read-only caller', () => {
  test('manifest and .mcp.json start archintel mcp with a token file; one opt-in Stop hook (ADR-015), no commands or agents', () => {
    const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'archintel');
    // The plugin ships with each release (#112).
    assert.equal(manifest.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, 'plugin version follows package.json');
    for (const k of ['hooks', 'commands', 'agents']) assert.ok(!(k in manifest), `manifest declares ${k}`);
    for (const k of ['commands', 'agents']) assert.equal(existsSync(join(PLUGIN, k)), false, `${k}/ exists`);
    // ADR-015: exactly one hook, on Stop, running the plugin's own read-only check script; it is opt-in inside the script.
    assert.deepEqual(readdirSync(join(PLUGIN, 'hooks')).sort(), ['hooks.json', 'stop-check.mjs']);
    const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
    assert.deepEqual(Object.keys(hooks), ['Stop']);
    assert.deepEqual(hooks.Stop.flatMap((g: { hooks: { type: string; command: string }[] }) => g.hooks.map((h) => [h.type, h.command])), [['command', 'node "${CLAUDE_PLUGIN_ROOT}"/hooks/stop-check.mjs']]);
    assert.match(readFileSync(join(PLUGIN, 'hooks', 'stop-check.mjs'), 'utf8'), /if \(process\.env\.ARCHINTEL_STOP_HOOK !== '1'\) process\.exit\(0\);/);
    const servers = Object.values(JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers) as { command: string; args: string[] }[];
    assert.equal(servers.length, 1);
    assert.equal(servers[0].command, 'archintel');
    assert.equal(servers[0].args[0], 'mcp');
    assert.ok(servers[0].args.includes('--token-file'));
    assert.ok(!servers[0].args.some((a) => /principal|admin|migrate/.test(a)));
    // Skills are guidance only (#132): each is one SKILL.md with a name and a description, no script beside it.
    const skills = readdirSync(join(PLUGIN, 'skills'));
    assert.deepEqual(skills, ['architecture-rules']);
    for (const s of skills) {
      assert.deepEqual(readdirSync(join(PLUGIN, 'skills', s)), ['SKILL.md']);
      assert.match(readFileSync(join(PLUGIN, 'skills', s, 'SKILL.md'), 'utf8'), new RegExp(`^---\\nname: ${s}\\ndescription: \\S`));
    }
  });

  test('#189 every rule sentence the skill shows is one md2 reads', async () => {
    const { extractMarkdown } = await import('../src/extract/adr.ts');
    const skill = readFileSync(join(PLUGIN, 'skills', 'architecture-rules', 'SKILL.md'), 'utf8');
    const lines = /## Writing a rule[\s\S]*?```text\n([\s\S]*?)```/.exec(skill)![1].trim().split('\n').filter((l) => !l.startsWith('Target date:'));
    const md = extractMarkdown(['## Decision', '', ...lines, 'Target date: 2027-Q1.'].join('\n'));
    assert.deepEqual(md.uninterpreted, {}, 'no example sentence is left uninterpreted');
    assert.equal(md.statements.length, lines.length, 'one statement per example');
    assert.equal(md.statements[0].ruleId, 'SET-1');
  });
});
