// Issue #92 (R3): configuration rules in a decision record are declared target claims, and the gap ledger
// compares each file a rule's path matches against the configuration facts Proofmesh gives (constitution VII,
// proofmesh#1061), imported as specs/018 defines. Synthetic monorepo, `.test` domains only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { compare } from '../src/analysis.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { fixturePath, ingest, type IngestResult } from '../src/ingest.ts';
import type { Claim, Corpus } from '../src/model.ts';
import { buildFixtureRepo } from '../src/sources/git.ts';

const ASOF = '2026-12-03T00:00:00Z';
let work: string, run: IngestResult;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-cfg-'));
  const repo = join(work, 'mono');
  const { B } = buildFixtureRepo(fixturePath('config-rules'), repo);
  run = ingest({
    git: [{ instance: 'git-cfg', repo: 'mono', path: repo, commits: [B] }], wikiExports: [fixturePath('config-rules', 'wiki')],
    mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
    proofmeshDataDir: join(work, 'pm'), capturedAt: ASOF,
  });
});
after(() => rmSync(work, { recursive: true, force: true }));

const gaps = (c: Corpus) => {
  const b = c.snapshots.find((s) => s.state === 'current' && s.scope === 'git-cfg/mono')!;
  const t = c.snapshots.find((s) => s.state === 'target')!;
  return compare(c, b, t, ASOF);
};
const table = (c: Corpus) => Object.fromEntries(gaps(c).map((r) => [r.subject, r.classification]));

const HOST_REACT = 'apps/host/module-federation.config.ts shares react with eager: true, singleton: true';
const HOST_DOM = 'apps/host/module-federation.config.ts shares react-dom with eager: true, singleton: true';
const CART_REACT = 'apps/cart/module-federation.config.ts shares react with import: false';
const CHECKOUT_REACT = 'apps/checkout/module-federation.config.ts shares react with import: false';
const PROFILE_REACT = 'apps/profile/module-federation.config.ts shares react with singleton: true';
const key = (pkg: string) => `apps/${pkg}/package.json declares federation.name`;
const FACTS = new Set(['config-read', 'declares-key', 'shares']);
const fact = (file: string, predicate: string, object: string) =>
  run.corpus.claims.find((k) => k.state === 'current' && k.subject === `path:${file}` && k.predicate === predicate && k.object === object)!;
const lines = (k: Claim) => k.evidence.map((id) => run.corpus.spans.find((s) => s.id === id)!.selector.lines);

test('configuration rules in a decision record are declared target claims; other sentences are counted', () => {
  const rules = run.corpus.claims.filter((k) => k.state === 'target' && (k.predicate === 'declares-key' || k.predicate === 'shares'));
  assert.deepEqual(rules.map((k) => [k.kind, k.state, k.subject, k.predicate, k.object, k.attrs.singleton, k.attrs.eager, k.attrs.import]).sort(), [
    ['declared', 'target', 'path:apps/*/package.json', 'declares-key', 'federation.name', undefined, undefined, undefined],
    ['declared', 'target', 'path:apps/cart/module-federation.config.ts', 'shares', 'react', undefined, undefined, 'false'],
    ['declared', 'target', 'path:apps/checkout/module-federation.config.ts', 'shares', 'react', undefined, undefined, 'false'],
    ['declared', 'target', 'path:apps/host/module-federation.config.ts', 'shares', 'react', 'true', 'true', undefined],
    ['declared', 'target', 'path:apps/host/module-federation.config.ts', 'shares', 'react-dom', 'true', 'true', undefined],
    ['declared', 'target', 'path:apps/profile/module-federation.config.ts', 'shares', 'react', 'true', undefined, undefined],
    ['declared', 'target', 'path:libs/*/package.json', 'declares-key', 'federation.name', undefined, undefined, undefined],
  ]);
  assert.ok(rules.every((k) => k.attrs.approval === 'accepted' && k.attrs.targetDate === '2027-Q1' && k.evidence.length === 1));
  assert.ok(!run.corpus.entities.some((e) => e.id.startsWith('unresolved:')), 'a path is not an unmapped entity');
  assert.deepEqual(run.limitations.map((l) => l.text).filter((l) => l.includes('not interpreted')),
    ['resolver:wiki-cfg/92/1: 1 sentence in "Decision" was not interpreted (md2)']);
});

test('Proofmesh configuration facts are imported as config-read, declares-key and shares claims citing the line', () => {
  const host = fact('apps/host/package.json', 'declares-key', 'federation.name');
  assert.equal(host.kind, 'declared'); // a .json file
  assert.match(host.createdBy, /^proofmesh:build@/);
  assert.deepEqual(lines(host), [[5, 5]]); // "name": "host" under "federation"
  assert.ok(fact('apps/host/package.json', 'declares-key', 'dependencies.react'), 'a key one level down');
  assert.equal(fact('apps/cart/package.json', 'declares-key', 'federation.name'), undefined);
  const dom = fact('apps/host/module-federation.config.ts', 'shares', 'react-dom');
  assert.equal(dom.kind, 'observed');
  assert.match(dom.createdBy, /^proofmesh:typescript@/);
  assert.deepEqual(lines(dom), [[6, 6]]);
  assert.deepEqual([dom.attrs.singleton, dom.attrs.eager], ['true', undefined], 'singleton, not eager');
  assert.equal(fact('apps/checkout/module-federation.config.ts', 'shares', 'react').attrs.import, 'false');
  // A file is read in full, or not: the read cites every fact Proofmesh gave for it.
  const read = fact('apps/host/package.json', 'config-read', 'read');
  assert.equal(read.attrs.outcome, 'read');
  assert.deepEqual(lines(read).map(String).sort(), ['2,2', '3,3', '4,6', '5,5', '7,10', '8,8', '9,9']);
  // A spread in `shared` leaves the file read in part: its entries are imported, the file is unreadable.
  const cart = fact('apps/cart/module-federation.config.ts', 'config-read', 'unreadable');
  assert.equal(cart.attrs.reason, 'Proofmesh read it only in part (a shared entry is a spread, shorthand, method or computed key)');
  assert.ok(fact('apps/cart/module-federation.config.ts', 'shares', 'react'));
  // proofmesh#1068: a config with no `shared` was read in full, so the read cites the whole file.
  assert.deepEqual(lines(fact('apps/profile/module-federation.config.ts', 'config-read', 'read')), [[1, 4]]);
});

test('without configuration facts every matched file is not comparable, never satisfied', () => {
  const c = { ...run.corpus, claims: run.corpus.claims.filter((k) => k.state !== 'current' || !FACTS.has(k.predicate)) };
  const rows = gaps(c);
  assert.ok(rows.length === 9 && rows.every((r) => r.classification === 'not-comparable'));
  assert.ok(rows.every((r) => r.target.claimIds.length === 1 && /^Unknown/.test(r.verdict)), 'each row cites its rule and says unknown');
  assert.match(rows.find((r) => r.subject === key('host'))!.baseline.text, /^No configuration facts for this file/);
  assert.match(rows.find((r) => r.subject.startsWith('libs/'))!.baseline.text, /No file in visible baseline evidence matches/);
});

test('with Proofmesh facts: a match, a missing key, singleton but not eager, import: false and an unreadable config', () => {
  const rows = gaps(run.corpus);
  assert.deepEqual(table(run.corpus), {
    [key('host')]: 'retained', [key('checkout')]: 'retained', [HOST_REACT]: 'retained', [CHECKOUT_REACT]: 'retained',
    [key('cart')]: 'added-to-target', [PROFILE_REACT]: 'added-to-target', [HOST_DOM]: 'changed', [CART_REACT]: 'not-comparable',
    'libs/*/package.json declares federation.name': 'not-comparable',
  });
  const row = (s: string) => rows.find((r) => r.subject === s)!;
  assert.deepEqual(row(key('host')).baseline.claimIds, [fact('apps/host/package.json', 'declares-key', 'federation.name').id]);
  // Absence is concluded only from a file read in full, and the row cites that read.
  assert.deepEqual(row(key('cart')).baseline.claimIds, [fact('apps/cart/package.json', 'config-read', 'read').id]);
  assert.match(row(key('cart')).verdict, /^Not satisfied in source\. Target date 2027-Q1 not yet due\.$/);
  assert.equal(row(HOST_DOM).baseline.text, 'Shares react-dom without eager: true (source: not set).');
  assert.deepEqual(row(CHECKOUT_REACT).baseline.claimIds, [fact('apps/checkout/module-federation.config.ts', 'shares', 'react').id]);
  assert.deepEqual(row(CART_REACT).baseline.claimIds, [fact('apps/cart/module-federation.config.ts', 'config-read', 'unreadable').id]);
  assert.equal(row(CART_REACT).baseline.text, 'The file could not be read: Proofmesh read it only in part (a shared entry is a spread, shorthand, method or computed key).');
  assert.deepEqual(row(PROFILE_REACT).baseline.claimIds, [fact('apps/profile/module-federation.config.ts', 'config-read', 'read').id], 'absence from a file read in full with no facts');
  assert.match(row(CART_REACT).verdict, /^Unknown/);
});

test('configuration rule forms outside the grammar are counted, never read', () => {
  const md = extractMarkdown(['## Decision', '',
    'Each `apps/*/package.json` declares `a.b.c`.', // three segments
    '`apps/host/webpack.config.js` shares `react` with strictVersion.', // a setting the grammar does not know
    'Each `apps/*/manifest.json` declares `name`.', // not a package.json
    '`apps/cart/webpack.config.js` shares `react` with `import: false` and eager.',
  ].join('\n'));
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object, s.settings]),
    [['apps/cart/webpack.config.js', 'shares', 'react', { import: 'false', eager: 'true' }]]);
  assert.deepEqual(md.uninterpreted, { Decision: 3 });
});
