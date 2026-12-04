// Feature 006 US1 (T13, FR-001, FR-005, FR-006): lexical evidence search over the authorized view.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { authorityUnavailable, authorizedView } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { impactPaths } from '../src/retrieval/edges.ts';
import { queryEvidence, tokenize, type EvidenceRequest } from '../src/retrieval/lexical.ts';
import { stableStringify } from '../src/util.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { AUDIENCE, ISSUER, mint } from '../fixtures/checkout/idp/idp.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-test-'));
const { questions } = loadJson<{ questions: { id: string; query: string }[] }>(fixturePath('checkout', 'questions.json'));
const ctx = { asOf: '2026-12-03T00:00:00Z' };
const view = async (r: FixtureRun, who: string) => await authorizedView(r.ingest.corpus, r.authority.principal(who), new PolicyBroker(r.authority), ['retrieve']);
const ask = async (r: FixtureRun, who: string, req: Omit<EvidenceRequest, 'concern'>) => queryEvidence(await view(r, who), { concern: 'test', ...req }, ctx);

/** Every question, plus a snapshot-scoped one and the impact paths, as the reviewer sees them. */
async function answers(r: FixtureRun) {
  const v = await view(r, 'reviewer');
  const target = v.snapshots.find((s) => s.label === 'wiki-a page 81 v7')!.id;
  return {
    questions: questions.map((q) => queryEvidence(v, { concern: q.id, query: q.query }, ctx)),
    scoped: queryEvidence(v, { concern: 'scoped', query: 'settlement', snapshotId: target }, ctx),
    paths: ['in', 'out'].map((direction) => impactPaths(v, { entityId: 'api:settlement-v1', direction: direction as 'in' | 'out', maxHops: 2 }, ctx)),
  };
}

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

describe('tokenize', () => {
  test('is deterministic: lowercase words, camelCase and punctuation split', () => {
    assert.deepEqual(tokenize('Checkout publishes SettlementRequested; Settlement.v1 owned_by team-finance'),
      ['checkout', 'publishes', 'settlement', 'requested', 'settlement', 'v1', 'owned', 'by', 'team', 'finance']);
    assert.deepEqual(tokenize(''), []);
  });
});

describe('queryEvidence results (T005)', () => {
  test('span handles with locator, kind, scope and coverage; at most 12; envelope fields present', async () => {
    const r = await ask(run, 'reviewer', { query: 'settlement checkout', limit: 50 });
    assert.ok(r.hits.length > 0 && r.hits.length <= 12);
    for (const h of r.hits) {
      assert.match(h.spanHandle, /^span_/);
      assert.match(h.locator, /^resolver:/);
      assert.ok(['file', 'page'].includes(h.kind));
      assert.ok(h.scope && h.coverage && h.snippet);
    }
    assert.equal(r.schemaVersion, '1');
    assert.equal(r.asOf, ctx.asOf);
    assert.ok(r.requestId);
    const scores = r.hits.map((h) => h.score);
    assert.deepEqual(scores, [...scores].sort((a, b) => b - a), 'ranked by score');
  });

  test('truncation is computed from authorized matches only', async () => {
    const r = await ask(run, 'reviewer', { query: 'settlement', limit: 1 });
    assert.equal(r.hits.length, 1);
    assert.ok(r.matched > 1 && r.truncated && r.partial);
  });

  test('restricted evidence is found only by a principal who may see it', async () => {
    assert.ok((await ask(run, 'sre', { query: 'ledger-reconciler finance' })).hits.some((h) => h.locator.startsWith('resolver:wiki-a/99/')));
    const r = await ask(run, 'reviewer', { query: 'ledger-reconciler finance' });
    assert.deepEqual([r.hits, r.matched, r.truncated], [[], 0, false]);
  });

  test('a denied snapshot and a nonexistent one give the same response', async () => {
    const hidden = run.ingest.corpus.snapshots.find((s) => s.scope === 'wiki-a/99')!.id;
    const a = await ask(run, 'reviewer', { query: 'settlement', snapshotId: hidden });
    const b = queryEvidence(await view(run, 'reviewer'), { concern: 'test', query: 'settlement', snapshotId: 'snap_0000000000000000' }, { ...ctx, requestId: a.requestId });
    assert.deepEqual(a, b);
    assert.deepEqual(a.hits, []);
  });

  test('authority unavailable: no content, and coverage says unavailable rather than no evidence (#29, T09)', async () => {
    const r = await ingestFixture();
    try {
      r.authority.offline = true;
      const stats = { decisions: 0, unknown: 0 };
      const v = await authorizedView(r.ingest.corpus, r.authority.principal('sre'), new PolicyBroker(r.authority), ['retrieve'], stats);
      const res = queryEvidence(v, { concern: 'test', query: 'settlement' }, { ...ctx, authorityUnavailable: authorityUnavailable(stats) });
      assert.deepEqual(res.hits, []);
      assert.equal(res.coverage, 'unavailable');
      assert.equal(res.partial, true);
    } finally { await r.cleanup(); }
  });

  test('denied items alone never set the outage signal, so it cannot hint at hidden evidence', async () => {
    const stats = { decisions: 0, unknown: 0 };
    await authorizedView(run.ingest.corpus, run.authority.principal('reviewer'), new PolicyBroker(run.authority), ['retrieve'], stats);
    assert.ok(stats.decisions > 0);
    assert.equal(stats.unknown, 0);
    assert.equal(authorityUnavailable(stats), false);
  });
});

describe('noninterference (T13)', () => {
  test('restricted page present or absent: identical IDs, ranking, counts, snippets and paths', async () => {
    const without = await ingestFixture(undefined, { omitPages: ['99'] });
    try { assert.deepEqual(await answers(without), await answers(run)); } finally { await without.cleanup(); }
  });

  test('hidden duplicate of a visible page present or absent: identical results', async () => {
    // Copy ADR-7 v7 into the restricted space as page 98, so every term also appears in hidden text.
    const dir = join(tmp(), 'fx');
    cpSync(fixturePath('checkout'), dir, { recursive: true });
    const mf = join(dir, 'wiki', 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    m.pages.push({ id: '98', space: 'SRE', parent: 'space-SRE', versions: [{ version: 7, file: 'pages/81/7.md', authoredAt: '2026-11-11T09:00:00Z' }] });
    writeFileSync(mf, JSON.stringify(m));
    const withDup = await ingestFixture(dir), without = await ingestFixture(dir, { omitPages: ['98'] });
    try {
      assert.ok((await ask(withDup, 'sre', { query: 'SettlementRequested' })).hits.some((h) => h.locator.startsWith('resolver:wiki-a/98/')), 'duplicate is indexed');
      assert.deepEqual(await answers(withDup), await answers(without));
      assert.deepEqual(await answers(withDup), await answers(run));
    } finally { await withDup.cleanup(); await without.cleanup(); }
  });
});

describe('archintel query', () => {
  test('query step runs with network and child processes denied, matching in-process output', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    execFileSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'ingest-fixture', '--ledger', ledger], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = execFileSync(process.execPath, ['--permission', `--allow-fs-read=*`, `--allow-fs-write=${dir}`,
      join(import.meta.dirname, '..', 'src', 'cli.ts'), 'query', '--ledger', ledger,
      '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer', '--concern', 'settlement interaction'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    const expected = queryEvidence(await view(run, 'reviewer'), { concern: 'settlement interaction' }, { asOf: run.ingest.scenario.asOf });
    assert.equal(out, stableStringify(expected));
    assert.ok(expected.hits.length > 0);
    // #39: the same answer for the reviewer's signed token, still with network and child processes denied.
    writeFileSync(join(dir, 'token.jwt'), mint({ iss: ISSUER, aud: AUDIENCE, sub: 'sub-0001', exp: Math.floor(Date.now() / 1000) + 300 }));
    const signed = execFileSync(process.execPath, ['--permission', `--allow-fs-read=*`, `--allow-fs-write=${dir}`,
      join(import.meta.dirname, '..', 'src', 'cli.ts'), 'query', '--ledger', ledger, '--authority', fixturePath('checkout', 'authority.json'),
      '--token', join(dir, 'token.jwt'), '--jwks', fixturePath('checkout', 'idp', 'jwks.json'), '--concern', 'settlement interaction'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    assert.equal(signed, out);
  });
});
