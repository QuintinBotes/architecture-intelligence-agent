// Feature 005 US3: audit without private text (FR-006, T11, SC-003).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { AUDIENCE, ISSUER, mint } from '../fixtures/checkout/idp/idp.ts';
import { FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { ingestFixture } from '../src/demo.ts';
import { fixturePath, loadJson, type Ingest } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { reviewPacket } from '../src/packet.ts';
import { AUDIT_FIELDS, AUDIT_RETENTION_DAYS, AuditLog, SYSTEM_PARTITION, type AuditEvent } from '../src/policy/audit.ts';
import { principalOf } from '../src/policy/identity.ts';
import { sha256 } from '../src/util.ts';

const CANARY = 'CANARY-archintel-7f3a9c-synthetic-do-not-log';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const dir = mkdtempSync(join(tmpdir(), 'archintel-audit-'));
const ledgerDir = join(dir, 'ledger');
let produced: Ingest;
let logs = '';
let events: AuditEvent[] = [];
let system: AuditEvent[] = [];
const queries: { status: number | null; stdout: string }[] = [];
const UNKEYED = sha256(`${ISSUER}|sub-0001`).slice(7, 19); // the pre-#27 packet handle

before(async () => {
  // A copy of the fixture with a synthetic secret in an authorized page's title and body.
  const fx = join(dir, 'fx');
  cpSync(fixturePath('checkout'), fx, { recursive: true });
  const page = join(fx, 'wiki/pages/81/7.md');
  writeFileSync(page, readFileSync(page, 'utf8')
    .replace('title: ADR-7 Settlement is requested asynchronously', `title: ADR-7 Settlement is requested asynchronously ${CANARY}`)
    .replace('## Context\n', `## Context\n\nBilling token ${CANARY} must never be logged.\n`));
  const L = new LocalLedger(ledgerDir);
  const r = await ingestFixture(fx, { ledger: L });
  produced = r.produced;
  await r.cleanup();
  await L.close();

  // Requests that pass, fail on policy and fail on authentication.
  const now = Math.floor(Date.now() / 1000);
  const requests: [string, number][] = [['sub-0001', now + 300], ['sub-0003', now + 300], ['sub-0001', now - 3600]];
  for (const [i, [sub, exp]] of requests.entries()) {
    writeFileSync(join(dir, 'token.jwt'), mint({ iss: ISSUER, aud: AUDIENCE, sub, exp }));
    const r = spawnSync(process.execPath, [CLI, 'review', '--ledger', ledgerDir, '--authority', fixturePath('checkout', 'authority.json'),
      '--token', join(dir, 'token.jwt'), '--jwks', fixturePath('checkout', 'idp', 'jwks.json'), '--out', join(dir, `out${i}`)],
    { encoding: 'utf8', env: { ...process.env, ARCHINTEL_AUDIT_KEY: 'test-only-audit-key' } });
    logs += r.stdout + r.stderr;
  }
  // #39: `query` with a signed token (once valid, once expired). Its stdout is the authorized answer, not a log.
  for (const exp of [now + 300, now - 3600]) {
    writeFileSync(join(dir, 'token.jwt'), mint({ iss: ISSUER, aud: AUDIENCE, sub: 'sub-0001', exp }));
    const r = spawnSync(process.execPath, [CLI, 'query', '--ledger', ledgerDir, '--authority', fixturePath('checkout', 'authority.json'),
      '--token', join(dir, 'token.jwt'), '--jwks', fixturePath('checkout', 'idp', 'jwks.json'), '--concern', `settlement ${CANARY}`],
    { encoding: 'utf8', env: { ...process.env, ARCHINTEL_AUDIT_KEY: 'test-only-audit-key' } });
    queries.push({ status: r.status, stdout: r.stdout });
    logs += r.stderr;
  }
  // #28: rejected tokens carrying the canary: forged signature under the trusted issuer, an untrusted issuer, garbage.
  const forged = mint({ iss: ISSUER, aud: AUDIENCE, sub: CANARY, exp: now + 300 }, { kid: CANARY }).replace(/\.[^.]*$/, '.AAAA');
  for (const tok of [forged, mint({ iss: `https://${CANARY}.x.test`, aud: AUDIENCE, sub: CANARY, exp: now + 300 }), CANARY]) {
    writeFileSync(join(dir, 'token.jwt'), tok);
    const r = spawnSync(process.execPath, [CLI, 'review', '--ledger', ledgerDir, '--authority', fixturePath('checkout', 'authority.json'),
      '--token', join(dir, 'token.jwt'), '--jwks', fixturePath('checkout', 'idp', 'jwks.json'), '--out', join(dir, 'rejected')],
    { encoding: 'utf8', env: { ...process.env, ARCHINTEL_AUDIT_KEY: 'test-only-audit-key' } });
    logs += r.stdout + r.stderr;
  }
  const back = new LocalLedger(ledgerDir);
  events = await back.audit('t1');
  system = await back.audit(SYSTEM_PARTITION);
  await back.close();
});

describe('US3 audit without private text', () => {
  test('T11 / SC-003: a canary secret in a source appears in no log or audit record', () => {
    assert.ok(events.length > 0 && logs.length > 0);
    assert.ok(!logs.includes(CANARY), 'not in stdout or stderr');
    assert.ok(!JSON.stringify(events).includes(CANARY), 'not in the audit trail');
    assert.ok(system.length > 0 && !JSON.stringify(system).includes(CANARY), 'not in the tenant-less trail of rejected tokens');
    assert.ok(queries[0].stdout.length > 0, 'control: the query answered');
    assert.ok(produced.corpus.revisions.some((r) => r.title?.includes(CANARY)), 'control: the canary was ingested');
  });

  test('FR-006 / US3-1: every audit event has only allowlisted fields, opaque handles and no private text', () => {
    for (const e of [...events, ...system]) {
      assert.deepEqual(Object.keys(e).sort(), [...AUDIT_FIELDS].sort());
      assert.match(e.operation, /^(review|decide|lookup|queryEvidence|authenticate)$/);
      assert.match(e.gate, /^(pass|fail|allow|deny|unknown|absent)$/);
      for (const h of [e.principal, e.item]) assert.ok(h === null || /^[0-9a-f]{24}$/.test(h), `opaque handle: ${h}`);
      assert.ok(e.errorClass === null || /^[A-Z_]+$/.test(e.errorClass));
      assert.equal(Date.parse(e.retainUntil) - Date.parse(e.at), AUDIT_RETENTION_DAYS * 86_400_000);
    }
    const text = JSON.stringify([...events, ...system]);
    const forbidden = [ISSUER, 'x.test', 'sub-000', produced.scenario.concern, 'SettlementRequested', 'pay.py',
      ...produced.corpus.revisions.flatMap((r) => [r.title, r.sourceLocator]), ...produced.corpus.items.map((i) => i.nativeId).filter((n) => n.length > 4)];
    for (const f of forbidden) if (f) assert.ok(!text.includes(f), `audit leaks ${f}`);
  });

  test('US3-1: each request is recorded with its gate result, error class, timing and versions', () => {
    const reviews = events.filter((e) => e.operation === 'review');
    assert.deepEqual(reviews.map((e) => [e.gate, e.errorClass]), [['pass', null], ['fail', 'POLICY_BLOCK']]);
    for (const e of reviews) { assert.equal(typeof e.ms, 'number'); assert.deepEqual(e.versions, produced.versions); }
    assert.ok(events.some((e) => e.operation === 'decide' && e.gate === 'allow' && e.purpose === 'export' && e.epoch === 1));
    const query = new Set(events.filter((e) => e.operation === 'queryEvidence').map((e) => e.requestId));
    assert.equal(new Set(events.map((e) => e.requestId).filter((id) => !query.has(id))).size, 2, 'the rejected token reached no tenant audit trail');
  });

  test('#28: each rejected token leaves one tenant-less event (reason class, timing, trusted issuer handle) and none in a tenant', () => {
    assert.deepEqual(system.map((e) => [e.operation, e.gate, e.errorClass]), [
      ['authenticate', 'fail', 'TOKEN_EXP'], // the expired review
      ['authenticate', 'fail', 'TOKEN_EXP'], // the expired query
      ['authenticate', 'fail', 'TOKEN_KID'], // the forged token names an unknown key
      ['authenticate', 'fail', 'TOKEN_ISS'],
      ['authenticate', 'fail', 'TOKEN_MALFORMED'],
    ]);
    for (const e of system) { assert.equal(e.principal, null); assert.equal(typeof e.ms, 'number'); assert.equal(e.versions, null); }
    // The issuer is kept, as a handle, only when it is one this deployment trusts; an attacker's `iss` is not.
    const [exp, , forged, untrusted, garbage] = system;
    assert.match(forged.item!, /^[0-9a-f]{24}$/);
    assert.equal(forged.item, exp.item, 'one handle per trusted issuer');
    assert.equal(untrusted.item, null);
    assert.equal(garbage.item, null);
    // A forged token naming the trusted issuer wrote nothing into that issuer's tenant.
    assert.ok(!events.some((e) => e.operation === 'authenticate' || e.errorClass?.startsWith('TOKEN_')));
  });

  test('#39: `query --token` authenticates first and appends one allowlisted event per request', () => {
    assert.deepEqual(queries.map((q) => q.status), [0, 1]);
    assert.ok(JSON.parse(queries[0].stdout).hits.length > 0);
    assert.equal(queries[1].stdout, '');
    const q = events.filter((e) => e.operation === 'queryEvidence');
    assert.equal(q.length, 1, 'the expired token reached no tenant trail');
    assert.deepEqual([q[0].gate, q[0].errorClass, q[0].versions], ['pass', null, produced.versions]);
    assert.equal(typeof q[0].ms, 'number');
    const review = events.find((e) => e.operation === 'review')!;
    assert.equal(q[0].principal, review.principal, 'the same keyed handle as review');
    assert.ok(events.some((e) => e.requestId === q[0].requestId && e.operation === 'decide' && e.purpose === 'retrieve'), 'its policy decisions are audited');
  });

  test('#27: the packet names the requester by the audit\'s keyed handle, never the unkeyed hash', async () => {
    const authority = new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
    const packet = async (key?: string, tenant = 't1') => {
      const audit = key === undefined ? undefined : new AuditLog(key, tenant, 'r');
      return { audit, ...(await reviewPacket({ ingest: produced, authority, principal: authority.principal('reviewer'), audit })) };
    };
    const a = await packet('k1');
    assert.match(a.packet.principal!, /^[0-9a-f]{24}$/);
    assert.equal(a.packet.principal, a.audit!.events[0].principal, 'the handle the audit trail records');
    assert.equal((await packet('k1')).packet.principal, a.packet.principal, 'stable under a pinned key');
    for (const other of [await packet('k2'), await packet('k1', 't2')]) assert.notEqual(other.packet.principal, a.packet.principal);
    assert.equal((await packet()).packet.principal, null, 'no audit trail, no requester handle');
    const random = new AuditLog('per-run-random', 't1', 'r', undefined, false);
    assert.equal((await reviewPacket({ ingest: produced, authority, principal: authority.principal('reviewer'), audit: random })).packet.principal, null, 'no configured key, no requester handle');
    for (const p of [a, await packet()]) assert.ok(!Object.values(p.files).join('\n').includes(UNKEYED));
    // End to end: the CLI packet's requester is its review event's principal.
    const manifest = JSON.parse(readFileSync(join(dir, 'out0', 'manifest.json'), 'utf8'));
    assert.equal(manifest.requester, events.find((e) => e.operation === 'review')!.principal);
    for (const n of readdirSync(join(dir, 'out0'))) assert.ok(!readFileSync(join(dir, 'out0', n), 'utf8').includes(UNKEYED), n);
  });

  test('handles are per-tenant HMACs: stable within a tenant, unlinkable across tenants or keys', () => {
    const p = principalOf('t1', ISSUER, 'sub-0001');
    const h = (key: string, tenant: string) => { const a = new AuditLog(key, tenant, 'r'); a.record({ operation: 'review', principal: p, item: 'wiki-a|81|7', gate: 'pass' }); return a.events[0]; };
    const a = h('k1', 't1');
    assert.equal(h('k1', 't1').principal, a.principal);
    assert.equal(h('k1', 't1').item, a.item);
    for (const other of [h('k1', 't2'), h('k2', 't1')]) { assert.notEqual(other.principal, a.principal); assert.notEqual(other.item, a.item); }
    assert.ok(!a.principal!.includes(UNKEYED), 'not the unkeyed pre-#27 handle');
  });
});
