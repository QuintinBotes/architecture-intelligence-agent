// Feature 009 (R2, R3; T02, T03): deployment manifests and IaC through Proofmesh. Whatever Proofmesh
// extracts is imported as declared intent; what it reports as not read becomes partial coverage with
// a reason class. Nothing here parses YAML, OpenAPI or HCL (constitution VII).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const lim = (path: string) => run.limitations.map((l) => l.text).filter((l) => l.startsWith(`${path}@`));
  assert.match(lim('api/big.json').join('\n'), /partial coverage \(oversize: max_file_bytes:1048576\)/);
  assert.match(lim('vendor/lib/x.py').join('\n'), /partial coverage \(vendored: vendored:linguist_vendored\)/);
  assert.match(lim('.gitattributes').join('\n'), /partial coverage \(unsupported: no_adapter:\.gitattributes\)/);
  const rev = (path: string) => run.corpus.revisions.find((r) => r.title === path);
  assert.equal(rev('vendor/lib/x.py')?.coverage, 'partial');
  assert.equal(rev('k8s/ledger.yaml')?.coverage, 'supported');
});

test('a literal Terraform resource is a declared claim anchored to its block; nothing is planned (T012, US3 AS1)', () => {
  const tf = readFileSync(join(fixturePath('artifacts'), 'repo', 'A', 'infra', 'main.tf'), 'utf8');
  const res = run.corpus.claims.filter((k) => k.predicate === 'resource_type').sort((a, b) => a.object.localeCompare(b.object));
  assert.deepEqual(res.map((k) => [k.subject, k.object]), [
    ['code:infra/main.tf#infra:aws_s3_bucket.ledger', 'aws_s3_bucket'],
    ['code:infra/main.tf#infra:aws_sqs_queue.settlement_requested', 'aws_sqs_queue'],
  ]);
  const queue = res[1];
  assert.equal(queue.kind, 'declared');
  assert.equal(queue.env, 'source-only');
  const block = tf.slice(0, tf.indexOf('}') + 1);
  assert.deepEqual(spanText(queue.evidence[0]), { path: 'infra/main.tf', lines: [1, 3], bytes: [0, Buffer.byteLength(block)] });
  assert.ok(queue.limitations.some((l) => /not planned or applied/.test(l)));
  assert.ok(!run.corpus.claims.some((k) => k.subject.includes('module.network')), 'a module call is reported partial, not declared');
});

test('a remote module is partial coverage; nothing is fetched or planned', () => {
  assert.match(run.limitations.map((l) => l.text).filter((l) => l.startsWith('infra/main.tf@')).join('\n'),
    /partial coverage \(external-module: git::https:\/\/git\.x\.test\/modules\/network\.git\?ref=v1\.2\.0\)/);
  assert.equal(run.corpus.revisions.find((r) => r.title === 'infra/main.tf')?.coverage, 'partial');
  assert.ok(!run.corpus.claims.some((k) => k.object.includes('git.x.test')), 'the module source is reported, not turned into a dependency');
});

test('a templated Helm manifest is partial coverage with its reason; nothing is rendered (T010, proofmesh#924)', () => {
  assert.match(run.limitations.map((l) => l.text).filter((l) => l.startsWith('helm/templates/deployment.yaml@')).join('\n'), /partial coverage \(templated: templated:helm\)/);
  assert.equal(run.corpus.revisions.find((r) => r.title === 'helm/templates/deployment.yaml')?.coverage, 'partial');
  assert.ok(!run.corpus.claims.some((k) => k.subject.includes('helm/templates/deployment.yaml')), 'no workload guessed from a template');
});
test('a malformed Kubernetes manifest is quarantined as malformed; no claim from it (T011, proofmesh#925)', () => {
  assert.match(run.limitations.map((l) => l.text).filter((l) => l.startsWith('k8s/broken.yaml@')).join('\n'), /partial coverage \(malformed: invalid_yaml:line \d+: /);
  assert.equal(run.corpus.revisions.find((r) => r.title === 'k8s/broken.yaml')?.coverage, 'partial');
  assert.ok(!run.corpus.claims.some((k) => k.subject.includes('k8s/broken.yaml')));
});
test('remote and relative OpenAPI $ref are partial coverage; nothing is fetched (T008, proofmesh#926)', () => {
  assert.ok(snap.symbols.some((s) => s.path === 'api/openapi.yaml' && s.kind === 'endpoint'), 'operations are read');
  const lim = run.limitations.map((l) => l.text).filter((l) => l.startsWith('api/openapi.yaml@')).join('\n');
  assert.match(lim, /partial coverage \(external-ref: https:\/\/schemas\.x\.test\/common\.yaml#\/components\/schemas\/Entry\)/);
  assert.match(lim, /partial coverage \(external-ref: \.\/shared\.yaml#\/components\/responses\/Entry\)/);
  assert.equal(run.corpus.revisions.find((r) => r.title === 'api/openapi.yaml')?.coverage, 'partial');
  assert.ok(!run.corpus.claims.some((k) => k.object.includes('schemas.x.test')), 'the reference is reported, not followed');
});

// Feature 009 US1: Backstage catalog entries through Proofmesh (proofmesh#903).
const spanText = (claimEvidence: string) => {
  const s = run.corpus.spans.find((x) => x.id === claimEvidence)!;
  return { path: run.corpus.revisions.find((r) => r.id === s.revisionId)!.title, lines: s.selector.lines, bytes: s.selector.bytes };
};
const catalogText = (path: string) => readFileSync(join(fixturePath('artifacts'), 'repo', 'A', path), 'utf8');

test('a catalog entry declares owned_by and provides, citing the entry line (T013, US1 AS1)', () => {
  const owned = run.corpus.claims.find((k) => k.predicate === 'owned_by' && k.subject === 'component:ledger');
  assert.ok(owned, 'declared owner imported');
  assert.equal(owned.kind, 'declared');
  assert.equal(owned.object, 'team:team-ledger');
  const at = catalogText('ledger/catalog-info.yaml').indexOf('owner: team-ledger');
  assert.deepEqual(spanText(owned.evidence[0]), { path: 'ledger/catalog-info.yaml', lines: [8, 8], bytes: [at, at + 'owner: team-ledger'.length] });
  const provides = run.corpus.claims.find((k) => k.predicate === 'provides' && k.subject === 'component:ledger');
  assert.equal(provides?.kind, 'declared');
  assert.equal(provides.object, 'api:ledger-v1');
  assert.deepEqual(spanText(provides.evidence[0]).lines, [10, 10]);
  assert.equal(run.corpus.entities.find((e) => e.id === 'team:team-ledger')?.type, 'team');
});

test('an entry without an owner yields no ownership claim, never "unowned" (US1 AS2)', () => {
  assert.ok(!run.corpus.claims.some((k) => k.predicate === 'owned_by' && k.subject === 'api:ledger-v1'));
  assert.ok(!JSON.stringify(run.corpus.claims).toLowerCase().includes('unowned'));
});

test('two catalog entries with one name are not merged; review required (T015)', () => {
  assert.ok(!run.corpus.claims.some((k) => k.subject === 'component:audit'), 'no merged entity');
  const owners = run.corpus.claims.filter((k) => k.predicate === 'owned_by' && k.subject.includes('#component:default/audit'));
  assert.deepEqual(owners.map((k) => k.object).sort(), ['team:team-audit', 'team:team-records']);
  assert.ok(owners.every((k) => k.limitations.some((l) => /review required/.test(l))));
  assert.ok(run.limitations.map((l) => l.text).includes('Catalog entity component:default/audit is declared by 2 entries (audit-copy/catalog-info.yaml, audit/catalog-info.yaml); review required, not merged'));
});
test('deployment intent carries the namespace its manifest declares as its environment (T006, proofmesh#927)', () => {
  const k = run.corpus.claims.find((x) => x.attrs.intent === 'deployment' && x.subject.includes('k8s/ledger.yaml'));
  assert.equal(k?.kind, 'declared');
  assert.equal(k.env, 'staging');
  assert.ok(k.limitations.some((l) => /not an observed deployment; environment is the namespace the manifest declares/.test(l)));
});
