// Feature 006 US2 (T04, FR-003, FR-004): bounded impact paths over the authorized view only.
// A small synthetic graph: scope "open" is visible to `u`; scope "secret" only to `admin`.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { authorizedView, FixtureAuthority } from '../src/authz.ts';
import type { Claim, ClaimKind, Corpus } from '../src/model.ts';
import { impactPaths } from '../src/retrieval/edges.ts';
import { hid } from '../src/util.ts';
import { PolicyBroker } from '../src/policy/broker.ts';

const authority = new FixtureAuthority({
  tenant: 't', issuer: 'https://idp.x.test', audience: 'archintel-review',
  principals: { u: { subject: 's-u', groups: ['eng'], purposes: ['retrieve'] }, admin: { subject: 's-a', groups: ['eng', 'sec'], purposes: ['retrieve'] } },
  grants: [{ instance: 'wiki-t', scope: 'open', groups: ['eng'] }, { instance: 'wiki-t', scope: 'secret', groups: ['sec'] }],
});

/** T ← A ← B ← F (F is 3 hops), T ← D (declared and inferred), A ↔ T cycle; hidden: T ← H ← C and an inferred E → T on a hidden premise. */
function graph(withSecret: boolean): Corpus {
  const c: Corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };
  const add = (scope: string | null, s: string, p: string, o: string, kind: ClaimKind = 'declared', premises: string[] = []): Claim => {
    const evidence: string[] = [];
    if (scope) {
      const n = `${s}-${p}-${o}`;
      const item = hid('item', n), rev = hid('rev', n), span = hid('span', n);
      c.items.push({ id: item, instance: 'wiki-t', nativeId: n, kind: 'page', parents: [scope], lifecycle: 'active', currentRevision: rev });
      c.revisions.push({ id: rev, itemId: item, nativeRevision: '1', capturedAt: '2026-12-03T00:00:00Z', authoredAt: null, mediaType: 'text/markdown',
        bodyDigest: 'sha256:0', parserVersion: 'md1', classification: 'internal', sourceLocator: `resolver:wiki-t/${n}/1`, coverage: 'supported', title: n });
      c.spans.push({ id: span, revisionId: rev, selector: { lines: [1, 1] }, quoteDigest: 'sha256:0', sourceLocator: `resolver:wiki-t/${n}/1#L1` });
      evidence.push(span);
    }
    const k: Claim = { id: hid('k', s, p, o, kind, premises), kind, subject: s, predicate: p, object: o, state: 'current', env: 'source-only',
      validFrom: null, validTo: null, evidence, premises, limitations: [], attrs: {}, createdBy: 'test' };
    c.claims.push(k);
    return k;
  };
  const e = (x: string) => `component:${x}`;
  add('open', e('a'), 'consumes', e('t'));
  add('open', e('b'), 'calls', e('a'));
  add('open', e('f'), 'calls', e('b'));
  add('open', e('c'), 'calls', e('h'));
  add('open', e('t'), 'calls', e('a'));
  const d = add('open', e('d'), 'calls', e('t'));
  add(null, e('d'), 'interacts', e('t'), 'inferred', [d.id]);
  if (withSecret) {
    const h = add('secret', e('h'), 'consumes', e('t'));
    add(null, e('e'), 'interacts', e('t'), 'inferred', [h.id]);
  }
  c.entities = [...new Set(c.claims.flatMap((k) => [k.subject, k.object]))].sort().map((id) => ({ id, type: 'component', name: id.split(':')[1] }));
  return c;
}

const view = async (who: string, withSecret = true) => await authorizedView(graph(withSecret), authority.principal(who), new PolicyBroker(authority), ['retrieve']);
const ctx = { asOf: '2026-12-03T00:00:00Z' };
const nodes = (r: ReturnType<typeof impactPaths>) => r.paths.map((p) => p.nodes.map((n) => n.split(':')[1]).join('<'));

describe('impactPaths (T04)', () => {
  test('only visible paths of at most two hops, each edge with its supporting claim', async () => {
    const r = impactPaths(await view('u'), { entityId: 'component:t', direction: 'in', maxHops: 5 }, ctx);
    assert.equal(r.maxHops, 2, 'maxHops is clamped to 2');
    assert.deepEqual(nodes(r), ['t<a', 't<a<b', 't<d', 't<d']);
    for (const p of r.paths) {
      assert.ok(p.nodes.length - 1 <= 2);
      assert.equal(p.edges.length, p.nodes.length - 1);
      for (const ed of p.edges) assert.ok(ed.claimId.startsWith('k_'));
    }
    assert.equal(r.schemaVersion, '1');
    assert.equal(r.partial, false);
    assert.ok(r.requestId && r.asOf === ctx.asOf && r.coverage);
  });

  test('a path through a denied node is absent, with no count, boundary node or truncation hint', async () => {
    const present = impactPaths(await view('u', true), { entityId: 'component:t', direction: 'in', maxHops: 2 }, ctx);
    const absent = impactPaths(await view('u', false), { entityId: 'component:t', direction: 'in', maxHops: 2 }, ctx);
    assert.deepEqual(present, absent);
    assert.doesNotMatch(JSON.stringify(present), /component:h|component:e|component:c|secret/);
    // The same traversal for a principal who may see the hidden scope does find it.
    assert.ok(nodes(impactPaths(await view('admin'), { entityId: 'component:t', direction: 'in', maxHops: 2 }, ctx)).includes('t<h<c'));
  });

  test('a hidden entity looks like a nonexistent one', async () => {
    const hidden = impactPaths(await view('u'), { entityId: 'component:h', direction: 'out', maxHops: 2 }, ctx);
    const missing = impactPaths(await view('u'), { entityId: 'component:zz', direction: 'out', maxHops: 2 }, { ...ctx, requestId: hidden.requestId });
    assert.deepEqual({ ...hidden, entityId: '' }, { ...missing, entityId: '' });
    assert.deepEqual(hidden.paths, []);
  });

  test('cycles terminate and no path revisits a node', async () => {
    for (const direction of ['in', 'out'] as const) {
      const r = impactPaths(await view('u'), { entityId: 'component:a', direction, maxHops: 2 }, ctx);
      for (const p of r.paths) assert.equal(new Set(p.nodes).size, p.nodes.length);
    }
    assert.deepEqual(nodes(impactPaths(await view('u'), { entityId: 'component:a', direction: 'out', maxHops: 2 }, ctx)), ['a<t']);
  });

  test('inferred edges are labeled separately from observed and declared ones (T010)', async () => {
    const r = impactPaths(await view('u'), { entityId: 'component:t', direction: 'in', maxHops: 1 }, ctx);
    const viaD = r.paths.filter((p) => p.nodes[1] === 'component:d');
    assert.deepEqual(viaD.map((p) => [p.edges[0].kind, p.inferred]).sort(), [['declared', false], ['inferred', true]]);
    assert.ok(r.paths.filter((p) => p.nodes[1] === 'component:a').every((p) => !p.inferred));
  });

  test('predicates filter the edges that may be expanded', async () => {
    assert.deepEqual(nodes(impactPaths(await view('u'), { entityId: 'component:t', predicates: ['consumes'], direction: 'in', maxHops: 2 }, ctx)), ['t<a']);
  });
});
