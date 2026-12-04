// Feature 009, US2 AS1 (R2, R3; T02): ADR status and supersession are declared claims, and only
// accepted, non-superseded decisions form target snapshots. Markdown is ours (md2); no extractor runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWikiVersion, builder, deriveTargetRules, fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { authorizedView, FixtureAuthority, supersede, type AuthorityConfig } from '../src/authz.ts';
import type { Corpus } from '../src/model.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { readWikiExport, type WikiVersion } from '../src/sources/wiki-export.ts';
import { stableStringify } from '../src/util.ts';

const load = (fixture: string) => {
  const b = builder(loadJson<Mappings>(fixturePath('checkout', 'mappings.json')));
  const w = readWikiExport(fixturePath(fixture, 'wiki'));
  for (const v of w.versions) addWikiVersion(b, w.instance, v, '2026-12-01T00:00:00Z');
  deriveTargetRules(b);
  const { c } = b;
  supersede(c); // as authorizedView does for a requester who sees every page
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

// #50 (T13): supersession is applied inside the requester's authorized view, so an ADR the requester
// cannot see, or one that was purged, changes nothing they see.
test('a hidden or purged accepted ADR does not remove a target the requester can see (#50)', async () => {
  const authority = new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
  const corpus = (withAdr: boolean) => {
    const b = builder(loadJson<Mappings>(fixturePath('checkout', 'mappings.json')));
    const w = readWikiExport(fixturePath('checkout', 'wiki'));
    const adr: WikiVersion = { pageId: '900', parent: 'space-SRE', version: 1, authoredAt: '2026-12-02T00:00:00Z', isCurrent: true, bytes: Buffer.from(
      '---\ntitle: ADR-90 Settlement by queue\nstatus: accepted\nsupersedes: wiki-a/81\n---\n# ADR-90 Settlement by queue\n\n## Decision\n\nCheckout publishes SettlementRequested.\n') };
    for (const v of withAdr ? [...w.versions, adr] : w.versions) addWikiVersion(b, w.instance, v, '2026-12-01T00:00:00Z');
    deriveTargetRules(b);
    return b.c;
  };
  const view = async (c: Corpus, who: string) => await authorizedView(c, authority.principal(who), new PolicyBroker(authority), ['retrieve']);
  const targets = (v: Corpus) => v.snapshots.filter((s) => s.state === 'target').map((s) => s.label).sort();
  const [present, absent] = [corpus(true), corpus(false)];
  assert.equal(stableStringify(await view(present, 'reviewer')), stableStringify(await view(absent, 'reviewer')), 'hidden ADR present vs absent: identical view');
  assert.deepEqual(targets(await view(present, 'reviewer')), ['wiki-a page 81 v7']);
  assert.deepEqual(targets(await view(present, 'sre')), ['wiki-a page 900 v1'], 'a requester who can see the ADR sees the supersession');
  for (const i of present.items) if (i.nativeId === '900') i.lifecycle = 'deleted';
  assert.equal(stableStringify(await view(present, 'sre')), stableStringify(await view(absent, 'sre')), 'purged ADR present vs absent: identical view');
});
