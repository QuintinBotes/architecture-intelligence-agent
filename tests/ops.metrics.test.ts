// Feature 016 US3: operational metrics and structured logs without private text or IDs (R9, T12).
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { authorizedView } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { countFallback, logLine, metricsText, resetMetrics, timed } from '../src/ops/metrics.ts';
import { reviewPacket } from '../src/packet.ts';
import { AUDIT_FIELDS, AuditLog } from '../src/policy/audit.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { queryEvidence } from '../src/retrieval/lexical.ts';
import { PublicError } from '../src/util.ts';

const CANARY = 'CANARY-archintel-7f3a9c-synthetic-do-not-log';
const sample = (text: string, name: string) => Number(text.split('\n').find((l) => l.startsWith(name + ' '))?.split(' ')[1] ?? NaN);

describe('metrics registry', () => {
  beforeEach(() => resetMetrics());

  test('timed counts requests by gate, error class and latency, and rethrows', () => {
    assert.equal(timed('query', () => 42), 42);
    assert.throws(() => timed('review', () => { throw new PublicError('POLICY_BLOCK', 'no'); }), PublicError);
    assert.throws(() => timed('review', () => { throw new Error('boom'); }), /boom/);
    const m = metricsText();
    assert.equal(sample(m, 'archintel_requests_total{operation="query",gate="pass"}'), 1);
    assert.equal(sample(m, 'archintel_requests_total{operation="review",gate="fail"}'), 2);
    assert.equal(sample(m, 'archintel_errors_total{operation="review",error_class="POLICY_BLOCK"}'), 1);
    assert.equal(sample(m, 'archintel_errors_total{operation="review",error_class="INTERNAL"}'), 1);
    assert.equal(sample(m, 'archintel_request_duration_seconds_count{operation="review"}'), 2);
    assert.equal(sample(m, 'archintel_request_duration_seconds_bucket{operation="review",le="+Inf"}'), 2);
    assert.match(m, /# TYPE archintel_request_duration_seconds histogram/);
  });

  test('histogram buckets are cumulative and end at the count', () => {
    for (let i = 0; i < 5; i++) timed('query', () => undefined);
    const lines = metricsText().split('\n').filter((l) => l.startsWith('archintel_request_duration_seconds_bucket{operation="query"'));
    const counts = lines.map((l) => Number(l.split(' ')[1]));
    assert.deepEqual([...counts].sort((a, b) => a - b), counts, 'non-decreasing');
    assert.equal(counts.at(-1), 5);
  });

  test('an error code shaped like an identifier is not used as a label value', () => {
    assert.throws(() => timed('review', () => { throw new PublicError('item_3f9a1c', 'x'); }));
    assert.throws(() => timed('review', () => { throw new PublicError(CANARY, 'x'); }));
    const m = metricsText();
    assert.ok(!m.includes('item_3f9a1c') && !m.includes(CANARY));
    assert.equal(sample(m, 'archintel_errors_total{operation="review",error_class="OTHER"}'), 2);
  });

  test('fallbacks are counted by reason', () => {
    countFallback('authz_changed');
    assert.equal(sample(metricsText(), 'archintel_fallback_total{reason="authz_changed"}'), 1);
  });
});

describe('no private text or IDs in metrics or logs (T12, SC-003)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-metrics-'));
  let run: FixtureRun;
  let logs = '';
  before(async () => {
    const fx = join(dir, 'fx');
    cpSync(fixturePath('checkout'), fx, { recursive: true });
    const page = join(fx, 'wiki/pages/81/7.md');
    writeFileSync(page, readFileSync(page, 'utf8')
      .replace('title: ADR-7 Settlement is requested asynchronously', `title: ADR-7 Settlement is requested asynchronously ${CANARY}`)
      .replace('## Context\n', `## Context\n\nBilling token ${CANARY} must never be logged.\n`));
    run = await ingestFixture(fx);
    resetMetrics();
    for (const who of ['reviewer', 'sre', 'guest']) {
      const principal = run.authority.principal(who);
      const audit = new AuditLog('test-only-audit-key', principal.tenant, `req-${who}`);
      try { await reviewPacket({ ingest: run.ingest, authority: run.authority, principal, audit }); } catch { /* guest has no export right */ }
      const view = await authorizedView(run.ingest.corpus, principal, new PolicyBroker(run.authority), ['retrieve']);
      queryEvidence(view, { concern: 'canary', query: `settlement ${CANARY}` }, { asOf: run.ingest.scenario.asOf });
      logs += audit.events.map(logLine).join('');
    }
  });
  after(() => run.cleanup());

  test('a canary secret, evidence text and item or subject IDs never reach metrics or logs', () => {
    const m = metricsText();
    assert.ok(sample(m, 'archintel_requests_total{operation="review",gate="pass"}') >= 1, 'control: reviews were measured');
    assert.ok(logs.length > 0, 'control: log lines were written');
    assert.ok(run.ingest.corpus.revisions.some((r) => r.title?.includes(CANARY)), 'control: the canary was ingested');
    const c = run.ingest.corpus;
    const forbidden = [CANARY, 'Billing token', 'sub-000', run.ingest.scenario.concern, ...c.revisions.flatMap((r) => [r.id, r.title, r.sourceLocator]),
      ...c.items.flatMap((i) => [i.id, i.nativeId.length > 4 ? i.nativeId : null]), ...c.spans.map((s) => s.id), ...c.entities.map((e) => e.name)];
    for (const f of forbidden) if (f) {
      assert.ok(!m.includes(f), `metrics leak ${f}`);
      assert.ok(!logs.includes(f), `logs leak ${f}`);
    }
  });

  test('log lines are JSON with allowlisted audit fields only', () => {
    for (const line of logs.trim().split('\n')) {
      const keys = Object.keys(JSON.parse(line));
      assert.ok(keys.every((k) => (AUDIT_FIELDS as readonly string[]).includes(k)), `allowlisted: ${keys}`);
    }
  });

  test('metric label names are drawn from a fixed allowlist', () => {
    const names = new Set([...metricsText().matchAll(/[{,]([a-z_]+)="/g)].map((x) => x[1]));
    assert.deepEqual([...names].filter((n) => !['operation', 'gate', 'error_class', 'reason', 'le'].includes(n)), []);
  });
});
