// #85: query hits are unique by locator and line range and spread across revisions (at most PER_REVISION each
// before other revisions fill in). Synthetic authorized views; queryEvidence runs after authorizedView.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Claim, Corpus, Revision, SourceItem, Span } from '../src/model.ts';
import { MAX_LIMIT, PER_REVISION, queryEvidence } from '../src/retrieval/lexical.ts';

const ctx = { asOf: '2026-12-03T00:00:00Z' };

/** One file item and revision per entry; each span is [line, claim objects it supports]. */
function corpus(files: { name: string; title: string; spans: [number, string[]][] }[]): Corpus {
  const c: Corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };
  let n = 0;
  for (const f of files) {
    const item: SourceItem = { id: `item_${f.name}`, instance: 'gh.test', nativeId: `repo:${f.name}`, kind: 'file', parents: [], lifecycle: 'active', currentRevision: `rev_${f.name}` };
    const rev: Revision = { id: `rev_${f.name}`, itemId: item.id, nativeRevision: 'c0', capturedAt: ctx.asOf, authoredAt: null, mediaType: 'text/plain', bodyDigest: 'd', parserVersion: 'p', classification: 'internal', sourceLocator: `resolver:repo/${f.name}`, coverage: 'supported', title: f.title };
    c.items.push(item); c.revisions.push(rev);
    for (const [line, objects] of f.spans) {
      const span: Span = { id: `span_${String(n++).padStart(4, '0')}`, revisionId: rev.id, selector: { lines: [line, line] }, quoteDigest: 'q', sourceLocator: `${rev.sourceLocator}#L${line}-L${line}` };
      c.spans.push(span);
      for (const o of objects) c.claims.push({ id: `claim_${n}_${o}`, kind: 'observed', subject: 'x', predicate: 'uses', object: o, state: 'current', env: 'source-only', validFrom: null, validTo: null, evidence: [span.id], premises: [], limitations: [], attrs: {}, createdBy: 't' } as Claim);
    }
  }
  return c;
}

test('one revision with many strong matches leaves room for a weaker revision', () => {
  const view = corpus([
    { name: 'resolver.ts', title: 'resolver', spans: Array.from({ length: 20 }, (_, i) => [i + 1, ['federation shared singleton eager']] as [number, string[]]) },
    { name: 'host.config.ts', title: 'host config', spans: [[7, ['federation shared']]] },
  ]);
  const r = queryEvidence(view, { concern: 'test', query: 'module federation shared singleton eager' }, ctx);
  assert.equal(r.hits.length, MAX_LIMIT);
  assert.ok(r.hits.some((h) => h.locator.includes('host.config.ts')), 'the weaker revision appears');
  assert.equal(r.hits.at(-1)!.locator, 'resolver:repo/host.config.ts#L7-L7', 'hits stay in rank order');
  assert.deepEqual([r.matched, r.truncated, r.partial], [21, true, true], 'matched counts every authorized match');
  // With PER_REVISION + 1 slots the weaker revision takes the last one; with fewer the cap fills from rank order.
  const four = queryEvidence(view, { concern: 'test', query: 'module federation shared singleton eager', limit: PER_REVISION + 1 }, ctx);
  assert.equal(four.hits.filter((h) => h.locator.includes('resolver.ts')).length, PER_REVISION);
  assert.ok(four.hits.some((h) => h.locator.includes('host.config.ts')));
});

test('spans sharing a locator produce one hit, the best-scoring span (ties by span id)', () => {
  const view = corpus([{ name: 'a.ts', title: 'a', spans: [[5, ['ledger']], [5, ['ledger', 'ledger settlement']], [9, ['ledger']], [9, ['ledger']]] }]);
  const r = queryEvidence(view, { concern: 'test', query: 'ledger settlement' }, ctx);
  assert.deepEqual(r.hits.map((h) => [h.locator, h.spanHandle]), [['resolver:repo/a.ts#L5-L5', 'span_0001'], ['resolver:repo/a.ts#L9-L9', 'span_0002']]);
  assert.deepEqual([r.matched, r.truncated, r.partial], [4, false, false], 'collapsed duplicates are not truncation');
});

test('a section locator over several lines keeps one hit per line range', () => {
  const view = corpus([{ name: 'adr.md', title: 'adr', spans: [[15, ['ledger']], [16, ['ledger']]] }]);
  for (const s of view.spans) s.sourceLocator = 'resolver:wiki.test/81/7#Decision:1';
  const r = queryEvidence(view, { concern: 'test', query: 'ledger' }, ctx);
  assert.deepEqual(r.hits.map((h) => h.selector.lines), [[15, 15], [16, 16]]);
});
