// Issue #92 (R3): configuration rules in a decision record are declared target claims, and the gap ledger
// compares each file a rule's path matches. Configuration facts come from Proofmesh (constitution VII); until
// proofmesh#1061 ships them every file is "not comparable", never satisfied. The fact contract an importer
// will meet is exercised here with claims added by hand. Synthetic monorepo, `.test` domains only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { compare } from '../src/analysis.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { exportCommit, readSnapshotExport, type PmSnapshot } from '../src/extract/proofmesh.ts';
import { fixturePath, ingest, type IngestResult } from '../src/ingest.ts';
import type { Claim, Corpus } from '../src/model.ts';
import { buildFixtureRepo } from '../src/sources/git.ts';

const ASOF = '2026-12-03T00:00:00Z';
let work: string, run: IngestResult, snap: PmSnapshot;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-cfg-'));
  const repo = join(work, 'mono');
  const { B } = buildFixtureRepo(fixturePath('config-rules'), repo);
  run = ingest({
    git: [{ instance: 'git-cfg', repo: 'mono', path: repo, commits: [B] }], wikiExports: [fixturePath('config-rules', 'wiki')],
    mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
    proofmeshDataDir: join(work, 'pm'), capturedAt: ASOF,
  });
  snap = readSnapshotExport(exportCommit(repo, B, join(work, 'pm'), 'mono'));
});
after(() => rmSync(work, { recursive: true, force: true }));

const gaps = (c: Corpus) => {
  const b = c.snapshots.find((s) => s.state === 'current' && s.scope === 'git-cfg/mono')!;
  const t = c.snapshots.find((s) => s.state === 'target')!;
  return compare(c, b, t, ASOF);
};
const table = (c: Corpus) => Object.fromEntries(gaps(c).map((r) => [r.subject, r.classification]));

/** The facts an importer of proofmesh#1061 output gives: a `config-read` claim per file, then one claim per key or shared entry. */
function withFacts(c: Corpus): Corpus {
  const out = structuredClone(c);
  const fact = (file: string, predicate: string, object: string, line: number, attrs: Record<string, string> = {}) => {
    const rev = out.revisions.find((r) => r.title === file)!;
    const span = { id: `span:${file}:${line}`, revisionId: rev.id, selector: { lines: [line, line] as [number, number] }, quoteDigest: 'sha256:0', sourceLocator: `${rev.sourceLocator}#L${line}` };
    out.spans.push(span);
    const k: Claim = {
      id: `k:${file}:${predicate}:${object}`, kind: 'declared', subject: `path:${file}`, predicate, object, state: 'current', env: 'source-only',
      validFrom: null, validTo: null, evidence: [span.id], premises: [], limitations: [], attrs, createdBy: 'test/importer-contract',
    };
    out.claims.push(k);
  };
  for (const f of ['apps/host/package.json', 'apps/cart/package.json', 'apps/checkout/package.json', 'apps/host/module-federation.config.ts']) fact(f, 'config-read', 'read', 1, { outcome: 'read' });
  fact('apps/host/package.json', 'declares-key', 'federation.name', 5);
  fact('apps/checkout/package.json', 'declares-key', 'federation.name', 5);
  fact('apps/cart/package.json', 'declares-key', 'dependencies.react', 5);
  fact('apps/host/module-federation.config.ts', 'shares', 'react', 5, { singleton: 'true', eager: 'true' });
  fact('apps/host/module-federation.config.ts', 'shares', 'react-dom', 6, { singleton: 'true' });
  fact('apps/cart/module-federation.config.ts', 'config-read', 'unreadable', 6, { outcome: 'unreadable', reason: 'a spread in `shared` is not a literal' });
  return out;
}

const HOST_REACT = 'apps/host/module-federation.config.ts shares react with eager: true, singleton: true';
const HOST_DOM = 'apps/host/module-federation.config.ts shares react-dom with eager: true, singleton: true';
const CART_REACT = 'apps/cart/module-federation.config.ts shares react with import: false';
const key = (pkg: string) => `apps/${pkg}/package.json declares federation.name`;

test('configuration rules in a decision record are declared target claims; other sentences are counted', () => {
  const rules = run.corpus.claims.filter((k) => k.predicate === 'declares-key' || k.predicate === 'shares');
  assert.deepEqual(rules.map((k) => [k.kind, k.state, k.subject, k.predicate, k.object, k.attrs.singleton, k.attrs.eager, k.attrs.import]).sort(), [
    ['declared', 'target', 'path:apps/*/package.json', 'declares-key', 'federation.name', undefined, undefined, undefined],
    ['declared', 'target', 'path:apps/cart/module-federation.config.ts', 'shares', 'react', undefined, undefined, 'false'],
    ['declared', 'target', 'path:apps/host/module-federation.config.ts', 'shares', 'react', 'true', 'true', undefined],
    ['declared', 'target', 'path:apps/host/module-federation.config.ts', 'shares', 'react-dom', 'true', 'true', undefined],
    ['declared', 'target', 'path:libs/*/package.json', 'declares-key', 'federation.name', undefined, undefined, undefined],
  ]);
  assert.ok(rules.every((k) => k.attrs.approval === 'accepted' && k.attrs.targetDate === '2027-Q1' && k.evidence.length === 1));
  assert.ok(!run.corpus.entities.some((e) => e.id.startsWith('unresolved:')), 'a path is not an unmapped entity');
  assert.deepEqual(run.limitations.map((l) => l.text).filter((l) => l.includes('not interpreted')),
    ['resolver:wiki-cfg/92/1: 1 sentence in "Decision" was not interpreted (md2)']);
});

test('without configuration facts every matched file is not comparable, never satisfied', () => {
  const rows = gaps(run.corpus);
  assert.deepEqual(table(run.corpus), {
    [CART_REACT]: 'not-comparable', [HOST_REACT]: 'not-comparable', [HOST_DOM]: 'not-comparable',
    [key('cart')]: 'not-comparable', [key('checkout')]: 'not-comparable', [key('host')]: 'not-comparable',
    'libs/*/package.json declares federation.name': 'not-comparable',
  });
  assert.ok(rows.every((r) => r.target.claimIds.length === 1 && /^Unknown/.test(r.verdict)), 'each row cites its rule and says unknown');
  assert.match(rows.find((r) => r.subject.startsWith('libs/'))!.baseline.text, /No file in visible baseline evidence matches/);
});

test('with configuration facts: a matching rule, a missing key, partial sharing and an unreadable config', () => {
  const c = withFacts(run.corpus);
  const rows = gaps(c);
  assert.deepEqual(table(c), {
    [key('host')]: 'retained', [key('checkout')]: 'retained', [HOST_REACT]: 'retained',
    [key('cart')]: 'added-to-target', [HOST_DOM]: 'changed', [CART_REACT]: 'not-comparable',
    'libs/*/package.json declares federation.name': 'not-comparable',
  });
  const row = (s: string) => rows.find((r) => r.subject === s)!;
  assert.deepEqual(row(key('host')).baseline.claimIds, ['k:apps/host/package.json:declares-key:federation.name']);
  // Absence is concluded only from a file read in full, and the row cites that read.
  assert.deepEqual(row(key('cart')).baseline.claimIds, ['k:apps/cart/package.json:config-read:read']);
  assert.match(row(key('cart')).verdict, /^Not satisfied in source\. Target date 2027-Q1 not yet due\.$/);
  assert.equal(row(HOST_DOM).baseline.text, 'Shares react-dom without eager: true (source: not set).');
  assert.deepEqual(row(CART_REACT).baseline.claimIds, ['k:apps/cart/module-federation.config.ts:config-read:unreadable']);
  assert.match(row(CART_REACT).verdict, /^Unknown/);
});

test('watch proofmesh#1061: Proofmesh gives no configuration facts for package.json keys or shared entries yet', () => {
  const at = (path: string, line: number) => [...snap.symbols.map((s) => s.evidence), ...snap.facts.flatMap((f) => f.evidence)]
    .filter((e) => e.path === path && e.startLine === line);
  const msg = 'Proofmesh now emits configuration facts (proofmesh#1061): import them as config-read, declares-key and shares claims (specs/018-configuration-rules) and update this test';
  assert.deepEqual(at('apps/host/package.json', 5), [], msg); // "name": "host" under "federation"
  assert.deepEqual(at('apps/host/module-federation.config.ts', 5), [], msg); // react: { singleton: true, eager: true }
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
