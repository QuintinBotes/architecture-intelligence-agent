// Feature 005 US1 (verified principal, mapped identity) and US2 (purpose-aware decisions, T07, T13).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { AUDIENCE, ISSUER, mint } from '../fixtures/checkout/idp/idp.ts';
import { authorizedView, FixtureAuthority, lookup, sourceRef, type AuthorityConfig, type SourceAuthority } from '../src/authz.ts';
import { ingestFixture, writeOutput, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { runRecord } from '../src/ledger/port.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { Decision } from '../src/model.ts';
import { reviewPacket } from '../src/packet.ts';
import { AuditLog, SYSTEM_PARTITION } from '../src/policy/audit.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { authenticate, type IssuerTrust } from '../src/policy/identity.ts';
import { PublicError } from '../src/util.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const JWKS_FILE = fixturePath('checkout', 'idp', 'jwks.json');
const AUTHORITY_FILE = fixturePath('checkout', 'authority.json');
const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-policy-'));
const cfg = () => JSON.parse(readFileSync(AUTHORITY_FILE, 'utf8')) as AuthorityConfig;
const now = () => Math.floor(Date.now() / 1000);
const token = (sub: string, over: Record<string, unknown> = {}) => mint({ iss: ISSUER, aud: AUDIENCE, sub, iat: now(), exp: now() + 300, ...over });
const T1: IssuerTrust = { issuer: ISSUER, tenant: 't1', audience: AUDIENCE, jwks: JSON.parse(readFileSync(JWKS_FILE, 'utf8')) };
const { ARCHINTEL_AUDIT_KEY: _unset, ...noKey } = process.env; // no configured audit key: a random one per run
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: noKey });
const reason = (r: string) => (e: unknown) => e instanceof PublicError && e.code === 'UNAUTHENTICATED' && (e as { reason?: string }).reason === r;

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());
const refOf = (nativeId: string) => {
  const c = run.ingest.corpus;
  const item = c.items.find((i) => i.nativeId === nativeId)!;
  return sourceRef(c, c.revisions.find((r) => r.id === item.currentRevision)!);
};

describe('US1 verified principal, mapped identity', () => {
  test('US1-1: a token for t1 naming t2 in its claims runs as t1 only; the tenant comes from the issuer', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const T2: IssuerTrust = { issuer: 'https://idp2.x.test', tenant: 't2', audience: AUDIENCE, jwks: { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 't2-key' }] } };
    assert.equal(authenticate(token('sub-0001', { tenant: 't2', tid: 't2' }), [T1, T2], now()).tenant, 't1');
    const t2Token = mint({ iss: T2.issuer, aud: AUDIENCE, sub: 'sub-0001', exp: now() + 300 }, { alg: 'RS256', kid: 't2-key' }, rsa.privateKey);
    assert.equal(authenticate(t2Token, [T1, T2], now()).tenant, 't2');
    // Claiming t2's issuer while signed with t1's key gets nowhere.
    assert.throws(() => authenticate(token('sub-0001', { iss: T2.issuer }), [T1, T2], now()), reason('kid'));
    assert.throws(() => authenticate(token('sub-0001', { iss: 'https://unknown.x.test' }), [T1, T2], now()), reason('iss'));
  });

  test('US1-1: a token-derived principal equals the fixture principal with the same issuer and subject', () => {
    assert.deepEqual(authenticate(token('sub-0001'), [T1], now()), run.authority.principal('reviewer'));
  });

  test('US1-2 / SC-001: an expired or unsigned token is rejected before any query (no tenant touched)', () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    mkdirSync(ledger); // an existing ledger: a missing one is LEDGER_MISSING (#106)
    for (const bad of [token('sub-0001', { exp: now() - 3600 }), token('sub-0001').replace(/\.[^.]*$/, '.')]) {
      writeFileSync(join(dir, 'token.jwt'), bad);
      const r = cli(['review', '--ledger', ledger, '--authority', AUTHORITY_FILE, '--token', join(dir, 'token.jwt'), '--jwks', JWKS_FILE, '--out', join(dir, 'out')]);
      assert.equal(r.status, 1);
      assert.equal(r.stderr, 'archintel: UNAUTHENTICATED: The request could not be authenticated.\n');
      // #28: the ledger holds only the tenant-less record of the rejection.
      assert.deepEqual(readdirSync(ledger).filter((n) => n.endsWith('.db')), [`${SYSTEM_PARTITION}.db`], 'no tenant partition was opened');
      assert.equal(existsSync(join(dir, 'out')), false);
    }
  });

  test('US1-3: two upstream accounts sharing an email are not joined; only the subject maps', async () => {
    const c = cfg();
    for (const n of ['reviewer', 'sre']) Object.assign(c.principals[n], { email: 'shared@x.test' });
    const authority = new FixtureAuthority(c);
    const p = authenticate(token('sub-0001', { email: 'shared@x.test' }), [T1], now());
    const view = async (who = p) => await authorizedView(run.ingest.corpus, who, new PolicyBroker(authority), ['retrieve']);
    assert.ok(!(await view()).items.some((i) => i.nativeId === '99'), 'the reviewer does not inherit the sre account');
    assert.ok((await view(authority.principal('sre'))).items.some((i) => i.nativeId === '99'), 'control: sre sees it');
  });

  test('T007: CLI review --token writes byte-identical files to --principal for the same subject', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    const L = new LocalLedger(ledger);
    await L.write('t1', run.produced.corpus, runRecord(run.produced));
    await L.close();
    writeFileSync(join(dir, 'token.jwt'), token('sub-0001'));
    const base = ['review', '--ledger', ledger, '--authority', AUTHORITY_FILE];
    assert.equal(cli([...base, '--principal', 'reviewer', '--out', join(dir, 'a')]).status, 0);
    const r = cli([...base, '--token', join(dir, 'token.jwt'), '--jwks', JWKS_FILE, '--out', join(dir, 'b')]);
    assert.equal(r.status, 0, r.stderr);
    for (const name of ['gaps.json', 'proposal.md', 'citations.json']) assert.equal(readFileSync(join(dir, 'b', name), 'utf8'), readFileSync(join(dir, 'a', name), 'utf8'), name);
  });

  test('determinism (#27): without a configured audit key, two CLI reviews write identical bytes and name no requester', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    const L = new LocalLedger(ledger);
    await L.write('t1', run.produced.corpus, runRecord(run.produced));
    await L.close();
    writeFileSync(join(dir, 'token.jwt'), token('sub-0001'));
    const read = (out: string) => Object.fromEntries(readdirSync(join(dir, out)).map((n) => [n, readFileSync(join(dir, out, n), 'utf8')]));
    for (const out of ['a', 'b']) {
      const r = cli(['review', '--ledger', ledger, '--authority', AUTHORITY_FILE, '--token', join(dir, 'token.jwt'), '--jwks', JWKS_FILE, '--out', join(dir, out)]);
      assert.equal(r.status, 0, r.stderr);
    }
    assert.deepEqual(read('b'), read('a'));
    assert.equal(JSON.parse(read('a')['manifest.json']).requester, null);
    // The audit trail still records both requests, under per-run keys: unlinkable, so different handles.
    const reviews = (await new LocalLedger(ledger).audit('t1')).filter((e) => e.operation === 'review');
    assert.equal(reviews.length, 2);
    assert.notEqual(reviews[0].principal, reviews[1].principal);
  });
});

describe('US2 purpose-aware decisions', () => {
  test('US2-1: allowed to retrieve but not export: the packet fails closed and nothing is written', async () => {
    const p = authenticate(token('sub-0003'), [T1], now());
    const broker = new PolicyBroker(run.authority);
    assert.deepEqual(await broker.decide(p, refOf('81'), 'retrieve'), { result: 'allow', epoch: run.authority.epoch });
    assert.deepEqual(await broker.decide(p, refOf('81'), 'export'), { result: 'deny', epoch: run.authority.epoch });
    const out = join(tmp(), 'review');
    await assert.rejects(async () => writeOutput(out, (await reviewPacket({ ingest: run.ingest, authority: run.authority, principal: p })).files),
      (e: unknown) => e instanceof PublicError && e.code === 'POLICY_BLOCK');
    assert.equal(existsSync(out), false);
  });

  test('US2-2 / FR-004: an unknown, offline, failing or malformed authority answer is a deny', async () => {
    const p = run.authority.principal('reviewer');
    const offline = new FixtureAuthority(cfg());
    offline.offline = true;
    const failing: SourceAuthority = { epoch: 1, async check() { throw new Error('upstream timeout'); } };
    const odd: SourceAuthority = { epoch: 1, check: async () => 'maybe' as Decision };
    for (const a of [offline, failing, odd]) {
      const broker = new PolicyBroker(a);
      assert.equal((await broker.decide(p, refOf('81'), 'retrieve')).result, 'unknown');
      assert.equal(await broker.allows(p, refOf('81'), 'retrieve'), false);
      assert.equal((await authorizedView(run.ingest.corpus, p, broker, ['retrieve'])).revisions.length, 0);
    }
  });

  test('US2-3 / T13 / SC-002: denied and nonexistent items give identical public responses; only the audit tells them apart', async () => {
    const audit = new AuditLog('test-key', 't1', 'req-t13');
    const broker = new PolicyBroker(run.authority, audit);
    const p = run.authority.principal('reviewer');
    const publicResponse = async (id: string) => {
      try { await lookup(run.ingest.corpus, p, broker, 'wiki-a', id, 'retrieve'); } catch (e) {
        assert.ok(e instanceof PublicError);
        return JSON.stringify({ code: e.code, message: e.message, keys: Object.keys(e) });
      }
      assert.fail(`${id} was returned`);
    };
    assert.equal(await publicResponse('99'), await publicResponse('98'));
    assert.equal((await lookup(run.ingest.corpus, p, broker, 'wiki-a', '81', 'retrieve')).id, run.ingest.corpus.items.find((i) => i.nativeId === '81')!.currentRevision);
    assert.deepEqual(audit.events.map((e) => [e.operation, e.gate]), [['decide', 'deny'], ['lookup', 'absent'], ['decide', 'allow']]);
  });

  test('edge: no grant is reused; every decision asks the authority live', async () => {
    const a = new FixtureAuthority(cfg());
    const broker = new PolicyBroker(a);
    const p = a.principal('sre');
    assert.equal(await broker.allows(p, refOf('99'), 'retrieve'), true);
    a.revokeGroup('sre', 'sre-private');
    assert.deepEqual(await broker.decide(p, refOf('99'), 'retrieve'), { result: 'deny', epoch: 2 });
    assert.equal(a.calls.length, 2);
  });

  test('T010 edge: group membership changes mid-request; the final check uses the live answer', async () => {
    const a = new FixtureAuthority(cfg());
    const { files, packet } = await reviewPacket({ ingest: run.ingest, authority: a, principal: a.principal('sre'), hooks: { beforeFinalCheck: () => a.revokeGroup('sre', 'sre-private') } });
    assert.doesNotMatch(Object.values(files).join('\n'), /ledger-reconciler/i);
    assert.ok(packet.policyEpoch > 1);
  });
});
