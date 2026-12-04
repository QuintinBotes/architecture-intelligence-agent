// Feature 006 US3 (T10 baseline, SC-003): recall@10, MRR and latency of lexical retrieval on the
// fixture questions, recorded to build/eval/retrieval-baseline.json for comparison in feature 013.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { authorizedView } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { queryEvidence } from '../src/retrieval/lexical.ts';
import { stableStringify } from '../src/util.ts';
import { PolicyBroker } from '../src/policy/broker.ts';

interface Question { id: string; type: string; principal: string; query: string; relevant: string[] }
const { questions } = loadJson<{ questions: Question[] }>(fixturePath('checkout', 'questions.json'));
const WARM = 5;

let present: FixtureRun, absent: FixtureRun;
before(async () => { [present, absent] = await Promise.all([ingestFixture(), ingestFixture(undefined, { omitPages: ['99'] })]); });
after(async () => { await present.cleanup(); await absent.cleanup(); });

/** Gold key of a span: instance/nativeId#Lline. */
function keyOf(r: FixtureRun, spanId: string) {
  const c = r.ingest.corpus, s = c.spans.find((x) => x.id === spanId)!;
  const item = c.items.find((i) => i.id === c.revisions.find((v) => v.id === s.revisionId)!.itemId)!;
  return `${item.instance}/${item.nativeId}#L${s.selector.lines![0]}`;
}

/** Authorize and query; the first call is cold, later identical calls are warm. */
async function measure(r: FixtureRun, q: Question) {
  const ms: number[] = [];
  let hits: string[] = [];
  for (let i = 0; i <= WARM; i++) {
    const t = performance.now();
    const view = await authorizedView(r.ingest.corpus, r.authority.principal(q.principal), new PolicyBroker(r.authority), ['retrieve']);
    hits = queryEvidence(view, { concern: q.id, query: q.query, limit: 10 }, { asOf: r.ingest.scenario.asOf }).hits.map((h) => keyOf(r, h.spanHandle));
    ms.push(performance.now() - t);
  }
  return { hits, cold: ms[0], warm: ms.slice(1) };
}

const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(3); };

test('records recall@10, MRR and cold/warm latency (T10 baseline)', async () => {
  const measured: Awaited<ReturnType<typeof measure>>[][] = [];
  for (const q of questions) measured.push([await measure(present, q), await measure(absent, q)]); // one at a time, so latencies do not overlap
  const rows = questions.map((q, i) => {
    const [m, a] = measured[i];
    const found = q.relevant.filter((k) => m.hits.includes(k)).length;
    const first = m.hits.findIndex((k) => q.relevant.includes(k));
    return { id: q.id, type: q.type, principal: q.principal, hits: m.hits.length,
      recallAt10: q.relevant.length ? found / q.relevant.length : null, reciprocalRank: q.relevant.length ? (first < 0 ? 0 : 1 / (first + 1)) : null,
      latencyMs: { present: { cold: m.cold, warm: m.warm }, absent: { cold: a.cold, warm: a.warm } } };
  });
  const scored = rows.filter((r) => r.recallAt10 !== null);
  const mean = (xs: number[]) => +(xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(4);
  const dist = (side: 'present' | 'absent', k: 'cold' | 'warm') => {
    const xs = rows.flatMap((r) => [r.latencyMs[side][k]].flat());
    return { p50: pct(xs, 0.5), p95: pct(xs, 0.95), n: xs.length };
  };
  const report = {
    feature: '006-authorized-retrieval', method: 'in-process BM25 over the authorized view (k1=1.2, b=0.75)', fixture: 'checkout',
    recordedAt: new Date().toISOString(), node: process.version,
    recallAt10: mean(scored.map((r) => r.recallAt10!)), mrr: mean(scored.map((r) => r.reciprocalRank!)), scoredQuestions: scored.length,
    latencyMs: { hiddenPresent: { cold: dist('present', 'cold'), warm: dist('present', 'warm') }, hiddenAbsent: { cold: dist('absent', 'cold'), warm: dist('absent', 'warm') } },
    note: 'Timing is measured and reported, not claimed free of side channels (spec assumption).',
    questions: rows.map((r) => ({ ...r, latencyMs: undefined })),
  };
  const out = join(import.meta.dirname, '..', 'build', 'eval');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'retrieval-baseline.json'), stableStringify(report));

  // Questions without visible evidence get nothing, not a nearest guess.
  for (const r of rows.filter((x) => x.type === 'unanswerable' || (x.type === 'hidden-only' && x.principal === 'reviewer'))) assert.equal(r.hits, 0, r.id);
  assert.ok(report.recallAt10 > 0 && report.mrr > 0);
});
