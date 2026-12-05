// Contract tests for the Proofmesh seam (ADR-011): run the real extractor on fixture bytes and
// prove the importer reads what it needs and refuses what it was not tested against.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { exportCommit, proofmeshBuild, readSnapshotExport, SUPPORTED_STORE_FORMATS } from '../src/extract/proofmesh.ts';
import { fixturePath } from '../src/ingest.ts';
import { buildFixtureRepo } from '../src/sources/git.ts';
import { PublicError } from '../src/util.ts';

let work: string, raw: Buffer, commit: string;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-pm-'));
  commit = buildFixtureRepo(fixturePath('checkout'), join(work, 'shop')).B;
  raw = exportCommit(join(work, 'shop'), commit, join(work, 'pm'), 'shop');
});
after(() => rmSync(work, { recursive: true, force: true }));

const parts = (b: Buffer) => {
  const n1 = b.indexOf(10), n2 = b.indexOf(10, n1 + 1);
  return { header: b.subarray(0, n1).toString(), manifest: JSON.parse(b.subarray(n1 + 1, n2).toString()), rest: b.subarray(n2 + 1) };
};
const rebuild = (header: string, manifest: object, rest: Buffer) => Buffer.concat([Buffer.from(`${header}\n${JSON.stringify(manifest)}\n`), rest]);
const refuses = (b: Buffer, code: string) => assert.throws(() => readSnapshotExport(b), (e: unknown) => e instanceof PublicError && e.code === code);

test('Proofmesh is the pinned build (#111)', () => {
  const pin = /PROOFMESH_COMMIT:-([0-9a-f]{40})/.exec(readFileSync(new URL('../scripts/install-proofmesh.sh', import.meta.url), 'utf8'))?.[1];
  assert.ok(pin, 'scripts/install-proofmesh.sh names a pin');
  const hash = proofmeshBuild().split('+')[1] ?? '';
  assert.ok(hash.length >= 7 && pin.startsWith(hash),
    `Proofmesh is not the pinned build ${pin}; run scripts/install-proofmesh.sh and set ARCHINTEL_PROOFMESH (found ${proofmeshBuild()})`);
});

test('reads the pinned commit, no-execution facts, and evidence with ranges and blob hashes', () => {
  const s = readSnapshotExport(raw);
  assert.equal(s.commit, commit);
  assert.ok(SUPPORTED_STORE_FORMATS.includes(s.storeFormat));
  const call = s.facts.find((f) => f.type === 'dispatches_to' && f.detail.rule === 'http_client');
  assert.ok(call, 'literal HTTP client call extracted');
  assert.equal(call.source.qualifiedName, 'checkout/pay:settle');
  const ev = call.evidence[0];
  assert.equal(ev.path, 'checkout/pay.py');
  assert.ok(ev.endLine >= ev.startLine && ev.endByte > ev.startByte);
  assert.match(ev.objectHash, /^[0-9a-f]{64}$/);
  const match = s.facts.find((f) => f.origin === 'contract_match' && f.type === 'dispatches_to');
  assert.equal(match?.target?.path, 'settlement/app.py', 'route contract match resolves to the handler');
});

test('the blob hash Proofmesh records equals sha256 of the bytes git stores', () => {
  const s = readSnapshotExport(raw);
  for (const [path, hash] of Object.entries(s.files)) {
    const fixtureFile = join(fixturePath('checkout'), 'repo', path.startsWith('deploy/') ? 'B' : 'A', path);
    const bytes = readFileSync(fixtureFile);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, path);
  }
});

test('fixed upstream: the HTTP call keeps its URL host (proofmesh#902)', () => {
  const s = readSnapshotExport(raw);
  const call = s.facts.find((f) => f.type === 'dispatches_to' && f.detail.rule === 'http_client');
  assert.equal(call?.detail.url_host, 'settlement.internal');
  assert.equal(call?.detail.url_path, '/v1/settle');
  assert.equal(s.facts.find((f) => f.origin === 'contract_match' && f.type === 'dispatches_to')?.detail.host, 'settlement.internal');
});

test('fixed upstream: catalog-info.yaml yields owner and providesApis at their lines (proofmesh#903)', () => {
  const s = readSnapshotExport(raw);
  const rel = (relation: string) => s.facts.find((f) => f.detail.rule === 'backstage_relation' && f.detail.relation === relation && f.source.qualifiedName === 'component:default/settlement');
  const owner = rel('owner');
  assert.equal(owner?.type, 'owned_by');
  assert.equal(owner.detail.ref, 'group:default/team-settlement');
  assert.deepEqual([owner.evidence[0].path, owner.evidence[0].startLine], ['settlement/catalog-info.yaml', 8]);
  assert.equal(rel('providesApis')?.target?.qualifiedName, 'api:default/settlement-v1');
  assert.ok(!s.facts.some((f) => f.type === 'owned_by' && f.source.qualifiedName === 'component:default/checkout'), 'no owner declared, none extracted');
});

test('fixed upstream: a catalog entity carries its literal metadata.title and location in its signature (proofmesh#940)', () => {
  const s = readSnapshotExport(raw);
  const entity = (ref: string) => s.symbols.find((x) => x.qualifiedName === ref);
  assert.match(entity('api:default/settlement-v1')?.signature ?? '', /; location: settlement; title: Settlement\.v1$/);
  assert.match(entity('component:default/checkout')?.signature ?? '', /; location: checkout$/, 'no title written, none recorded');
  const def = s.facts.find((f) => f.detail.rule === 'backstage_definition');
  assert.equal(def?.targetFile, 'settlement/openapi.yaml', 'the API definition is linked to its file');
});

test('reads an export from its path in chunks: same snapshot, a manifest line longer than a chunk, truncation refused (#66)', () => {
  const p = parts(raw), file = join(work, 'export.pmsnap');
  writeFileSync(file, rebuild(p.header, { ...p.manifest, padding: 'x'.repeat(9 << 20) }, p.rest));
  assert.deepEqual(readSnapshotExport(file), readSnapshotExport(raw));
  writeFileSync(file, raw.subarray(0, raw.indexOf(10) + 100));
  assert.throws(() => readSnapshotExport(file), (e: unknown) => e instanceof PublicError && e.code === 'EXTRACTOR_FORMAT');
});

test('refuses an unknown export header', () => {
  const p = parts(raw);
  refuses(rebuild('proofmesh-snapshot 9.9', p.manifest, p.rest), 'EXTRACTOR_FORMAT');
});

test('refuses a store whose digest does not match the manifest', () => {
  const p = parts(raw);
  const rest = Buffer.from(p.rest);
  rest[200] ^= 0xff;
  refuses(rebuild(p.header, p.manifest, rest), 'EXTRACTOR_INTEGRITY');
});

test('refuses a snapshot built with trusted build evaluation', () => {
  const p = parts(raw);
  refuses(rebuild(p.header, { ...p.manifest, snapshot: { ...p.manifest.snapshot, analysis_mode: 'trusted_build' } }, p.rest), 'EXTRACTOR_TRUST');
});
