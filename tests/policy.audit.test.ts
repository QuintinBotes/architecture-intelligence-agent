// Feature 005 US3: audit without private text (FR-006, T11, SC-003).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { AUDIENCE, ISSUER, mint } from '../fixtures/checkout/idp/idp.ts';
import { ingestFixture } from '../src/demo.ts';
import { fixturePath, type Ingest } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { AUDIT_FIELDS, AUDIT_RETENTION_DAYS, AuditLog, type AuditEvent } from '../src/policy/audit.ts';
import { principalOf } from '../src/policy/identity.ts';

const CANARY = 'CANARY-archintel-7f3a9c-synthetic-do-not-log';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const dir = mkdtempSync(join(tmpdir(), 'archintel-audit-'));
const ledgerDir = join(dir, 'ledger');
let produced: Ingest;
let logs = '';
let events: AuditEvent[] = [];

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
  const back = new LocalLedger(ledgerDir);
  events = await back.audit('t1');
  await back.close();
});

describe('US3 audit without private text', () => {
  test('T11 / SC-003: a canary secret in a source appears in no log or audit record', () => {
    assert.ok(events.length > 0 && logs.length > 0);
    assert.ok(!logs.includes(CANARY), 'not in stdout or stderr');
    assert.ok(!JSON.stringify(events).includes(CANARY), 'not in the audit trail');
    assert.ok(produced.corpus.revisions.some((r) => r.title?.includes(CANARY)), 'control: the canary was ingested');
  });

  test('FR-006 / US3-1: every audit event has only allowlisted fields, opaque handles and no private text', () => {
    for (const e of events) {
      assert.deepEqual(Object.keys(e).sort(), [...AUDIT_FIELDS].sort());
      assert.match(e.operation, /^(review|decide|lookup)$/);
      assert.match(e.gate, /^(pass|fail|allow|deny|unknown|absent)$/);
      for (const h of [e.principal, e.item]) assert.ok(h === null || /^[0-9a-f]{24}$/.test(h), `opaque handle: ${h}`);
      assert.ok(e.errorClass === null || /^[A-Z_]+$/.test(e.errorClass));
      assert.equal(Date.parse(e.retainUntil) - Date.parse(e.at), AUDIT_RETENTION_DAYS * 86_400_000);
    }
    const text = JSON.stringify(events);
    const forbidden = [ISSUER, 'x.test', 'sub-000', produced.scenario.concern, 'SettlementRequested', 'pay.py',
      ...produced.corpus.revisions.flatMap((r) => [r.title, r.sourceLocator]), ...produced.corpus.items.map((i) => i.nativeId).filter((n) => n.length > 4)];
    for (const f of forbidden) if (f) assert.ok(!text.includes(f), `audit leaks ${f}`);
  });

  test('US3-1: each request is recorded with its gate result, error class, timing and versions', () => {
    const reviews = events.filter((e) => e.operation === 'review');
    assert.deepEqual(reviews.map((e) => [e.gate, e.errorClass]), [['pass', null], ['fail', 'POLICY_BLOCK']]);
    for (const e of reviews) { assert.equal(typeof e.ms, 'number'); assert.deepEqual(e.versions, produced.versions); }
    assert.ok(events.some((e) => e.operation === 'decide' && e.gate === 'allow' && e.purpose === 'export' && e.epoch === 1));
    assert.equal(new Set(events.map((e) => e.requestId)).size, 2, 'the rejected token reached no tenant audit trail');
  });

  test('handles are per-tenant HMACs: stable within a tenant, unlinkable across tenants or keys', () => {
    const p = principalOf('t1', ISSUER, 'sub-0001');
    const h = (key: string, tenant: string) => { const a = new AuditLog(key, tenant, 'r'); a.record({ operation: 'review', principal: p, item: 'wiki-a|81|7', gate: 'pass' }); return a.events[0]; };
    const a = h('k1', 't1');
    assert.equal(h('k1', 't1').principal, a.principal);
    assert.equal(h('k1', 't1').item, a.item);
    for (const other of [h('k1', 't2'), h('k2', 't1')]) { assert.notEqual(other.principal, a.principal); assert.notEqual(other.item, a.item); }
    assert.ok(!a.principal!.includes(p.handle), 'not the unkeyed packet handle');
  });
});
