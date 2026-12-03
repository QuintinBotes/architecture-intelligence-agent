// Feature 009 (R2, R3; T02, T03): deployment manifests and IaC through Proofmesh. Whatever Proofmesh
// extracts is imported as declared intent; what it reports as not read becomes partial coverage with
// a reason class. Nothing here parses YAML, OpenAPI or HCL (constitution VII).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { exportCommit, readSnapshotExport, type PmSnapshot } from '../src/extract/proofmesh.ts';
import { fixturePath, ingest, type IngestResult } from '../src/ingest.ts';
import { buildFixtureRepo, git, resolveCommit } from '../src/sources/git.ts';

let work: string, run: IngestResult, snap: PmSnapshot;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-art-'));
  const repo = join(work, 'shop');
  buildFixtureRepo(fixturePath('artifacts'), repo);
  // Over the 1 MiB pilot cap; generated so the repository carries no large file.
  writeFileSync(join(repo, 'api', 'big.json'), JSON.stringify({ openapi: '3.0.3', paths: {}, 'x-filler': 'x'.repeat(1_100_000) }));
  git(repo, ['add', '-A']);
  const at = '2026-11-25T10:00:00Z';
  git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'C: oversize artifact'],
    { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@x.test', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@x.test', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
  const commit = resolveCommit(repo, 'HEAD');
  run = ingest({
    git: [{ instance: 'git-art', repo: 'shop', path: repo, commits: [commit] }], wikiExports: [],
    mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
    proofmeshDataDir: join(work, 'pm'), capturedAt: '2026-12-01T00:00:00Z',
  });
  snap = readSnapshotExport(exportCommit(repo, commit, join(work, 'pm'), 'shop'));
});
after(() => rmSync(work, { recursive: true, force: true }));

test('a deployment manifest is declared deployment intent, never an observed deployment', () => {
  const k = run.corpus.claims.find((x) => x.subject.includes('k8s/ledger.yaml'));
  assert.ok(k, 'Proofmesh workload fact imported');
  assert.equal(k.kind, 'declared');
  assert.equal(k.attrs.intent, 'deployment');
  assert.match(k.object, /@sha256:1{64}$/);
  assert.ok(k.limitations.some((l) => /not an observed deployment/.test(l)));
  assert.ok(!run.corpus.claims.some((x) => x.kind === 'observed' && x.env === 'production'), 'no observed production claim');
  assert.ok(!run.corpus.claims.some((x) => x.kind === 'observed' && /\.(ya?ml|tf|json)$/.test(x.subject.split('#')[0])), 'no observed claim from an artifact');
});

test('files Proofmesh did not read are partial coverage with a reason class', () => {
  const lim = (path: string) => run.limitations.filter((l) => l.startsWith(`${path}@`));
  assert.match(lim('api/big.json').join('\n'), /partial coverage \(oversize: max_file_bytes:1048576\)/);
  assert.match(lim('vendor/lib/x.py').join('\n'), /partial coverage \(vendored: vendored:linguist_vendored\)/);
  assert.match(lim('.gitattributes').join('\n'), /partial coverage \(unsupported: no_adapter:\.gitattributes\)/);
  const rev = (path: string) => run.corpus.revisions.find((r) => r.title === path);
  assert.equal(rev('vendor/lib/x.py')?.coverage, 'partial');
  assert.equal(rev('k8s/ledger.yaml')?.coverage, 'supported');
});

test('a remote module is partial coverage; nothing is fetched or planned', () => {
  assert.match(run.limitations.filter((l) => l.startsWith('infra/main.tf@')).join('\n'),
    /partial coverage \(external-module: git::https:\/\/git\.x\.test\/modules\/network\.git\?ref=v1\.2\.0\)/);
  assert.equal(run.corpus.revisions.find((r) => r.title === 'infra/main.tf')?.coverage, 'partial');
  assert.ok(!run.corpus.claims.some((k) => k.object.includes('git.x.test')), 'the module source is reported, not turned into a dependency');
});

// Known gaps, tracked upstream. Each assertion flips when Proofmesh fixes the issue; then classify the
// new reason in coverageReason (src/extract/proofmesh.ts) and update docs/support-matrix-artifacts.md.
test('known gap proofmesh#924: a templated Helm manifest carries no reason', () => {
  assert.ok(!snap.coverage.some((c) => c.path === 'helm/templates/deployment.yaml'));
  assert.ok(!snap.symbols.some((s) => s.path === 'helm/templates/deployment.yaml'));
});
test('known gap proofmesh#925: a malformed Kubernetes manifest reads as indexed', () => {
  assert.ok(!snap.coverage.some((c) => c.path === 'k8s/broken.yaml'));
});
test('known gap proofmesh#926: remote and relative OpenAPI $ref are not recorded', () => {
  assert.ok(snap.symbols.some((s) => s.path === 'api/openapi.yaml' && s.kind === 'endpoint'), 'operations are read');
  assert.ok(!snap.coverage.some((c) => c.path === 'api/openapi.yaml'));
  assert.ok(!JSON.stringify(snap.facts).includes('schemas.x.test'));
});
test('known gap proofmesh#927: workload facts carry no namespace, so no environment is declared', () => {
  const f = snap.facts.find((x) => x.source.kind === 'workload');
  assert.ok(f && f.detail.image, 'image digest captured');
  assert.ok(!JSON.stringify(f.detail).includes('staging'));
  assert.equal(run.corpus.claims.find((k) => k.attrs.intent === 'deployment')?.env, 'source-only');
});
