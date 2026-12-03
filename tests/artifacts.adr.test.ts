// Feature 009, US2 AS1 (R2, R3; T02): ADR status and supersession are declared claims, and only
// accepted, non-superseded decisions form target snapshots. Markdown is ours (md1); no extractor runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWikiVersion, builder, deriveTargetRules, fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { readWikiExport } from '../src/sources/wiki-export.ts';

const load = (fixture: string) => {
  const b = builder(loadJson<Mappings>(fixturePath('checkout', 'mappings.json')));
  const w = readWikiExport(fixturePath(fixture, 'wiki'));
  for (const v of w.versions) addWikiVersion(b, w.instance, v, '2026-12-01T00:00:00Z');
  deriveTargetRules(b);
  const { c } = b;
  const targets = c.snapshots.filter((s) => s.state === 'target').map((s) => s.label).sort();
  const decl = (subject: string, predicate: string) => c.claims.filter((k) => k.subject === subject && k.predicate === predicate);
  return { c, targets, decl, entities: [...b.entities.values()] };
};

test('status and supersession links in frontmatter become declared claims anchored to their line', () => {
  const { c, decl, entities } = load('artifacts');
  const [status] = decl('decision:ADR-2', 'status');
  assert.equal(status.object, 'accepted');
  assert.equal(status.kind, 'declared');
  const span = c.spans.find((s) => s.id === status.evidence[0])!;
  assert.deepEqual(span.selector.lines, [4, 4], 'status: line of the frontmatter');
  const [sup] = decl('decision:ADR-2', 'supersedes');
  assert.equal(sup.object, 'decision:ADR-1');
  assert.deepEqual(c.spans.find((s) => s.id === sup.evidence[0])!.selector.lines, [6, 6]);
  assert.equal(decl('decision:ADR-4', 'superseded_by')[0].object, 'decision:ADR-2');
  assert.equal(decl('decision:ADR-9', 'supersedes_version')[0].object, '1');
  assert.ok(entities.some((e) => e.id === 'decision:ADR-2' && e.type === 'decision'));
});

test('only accepted, non-superseded decisions form target snapshots; conflicting accepted decisions are both kept', () => {
  const { targets } = load('artifacts');
  assert.deepEqual(targets, [
    'wiki-adr page 11 v1', // ADR-2 accepted; a proposed ADR-3 claiming to supersede it does not take effect
    'wiki-adr page 14 v1', // ADR-5 and ADR-6 are both accepted and conflict: both kept, none chosen
    'wiki-adr page 15 v1',
    'wiki-adr page 17 v2', // ADR-9 v2 supersedes v1 of the same page
  ]);
  // Not targets: ADR-1 (superseded by accepted ADR-2), ADR-3 (proposed), ADR-4 (superseded-by), ADR-8 (rejected), ADR-9 v1.
});

test('conflicting accepted decisions keep both declared statements side by side', () => {
  const { c } = load('artifacts');
  const fromCheckout = c.claims.filter((k) => k.state === 'target' && k.kind === 'declared' && k.subject === 'component:checkout' && k.attrs.approval === 'accepted');
  assert.deepEqual(fromCheckout.map((k) => `${k.predicate} ${k.object}`).sort(), ['calls component:settlement', 'publishes event:SettlementRequested']);
});

test('a superseded or non-accepted decision keeps its statements and status, but not a target', () => {
  const { decl, c } = load('artifacts');
  assert.equal(decl('decision:ADR-1', 'status')[0].object, 'accepted', 'its own label is kept as written');
  assert.equal(decl('decision:ADR-8', 'status')[0].object, 'rejected');
  assert.ok(c.claims.some((k) => k.attrs.approval === 'rejected' && k.predicate === 'calls'), 'statement kept with its approval label');
});

test('checkout ADR-7: the proposed v6 forms no target, the accepted v7 does and declares it supersedes v6', () => {
  const { targets, decl } = load('checkout');
  assert.deepEqual(targets, ['wiki-a page 81 v7']);
  assert.deepEqual(decl('decision:wiki-a/81', 'status').map((k) => k.object).sort(), ['accepted', 'proposed']);
  assert.equal(decl('decision:wiki-a/81', 'supersedes_version')[0].object, '6');
});
