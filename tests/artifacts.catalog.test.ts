// Feature 009 SC-001 (T014): Backstage catalog entries, read by Proofmesh, name components and APIs in
// place of the reviewed mapping, and the checkout packet does not change.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson, signatureFields, type Mappings } from '../src/ingest.ts';
import { reviewPacket } from '../src/packet.ts';

const CATALOGED = ['component:checkout', 'component:settlement', 'api:settlement-v1'];
let work: string, reviewed: FixtureRun, cataloged: FixtureRun, escaped: FixtureRun;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'archintel-catalog-'));
  const dir = join(work, 'checkout');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  const m = loadJson<Mappings>(join(dir, 'mappings.json'));
  m.components = m.components.filter((x) => !CATALOGED.includes(x.id));
  m.apis = m.apis.filter((x) => !CATALOGED.includes(x.id));
  writeFileSync(join(dir, 'mappings.json'), JSON.stringify(m));
  // proofmesh#963: values holding `; ` or quotes come back as JSON strings in the signature.
  const esc = join(work, 'escaped');
  cpSync(dir, esc, { recursive: true });
  const cat = join(esc, 'repo/A/settlement/catalog-info.yaml');
  writeFileSync(cat, readFileSync(cat, 'utf8').replace('title: Settlement.v1', `title: 'Settlement; v1 "EU"'`)
    .replace('lifecycle: production\n  owner: team-settlement\n  providesApis', 'lifecycle: "production; title: Payments"\n  owner: team-settlement\n  providesApis'));
  [reviewed, cataloged, escaped] = [await ingestFixture(), await ingestFixture(dir), await ingestFixture(esc)];
});
after(async () => { await reviewed.cleanup(); await cataloged.cleanup(); await escaped.cleanup(); rmSync(work, { recursive: true, force: true }); });

const packet = async (run: FixtureRun) => (await reviewPacket({ ingest: run.ingest, authority: run.authority, principal: run.authority.principal('reviewer') })).files;

test('SC-001: the checkout packet is byte-identical with components and APIs from catalog evidence', async () => {
  assert.deepEqual(await packet(cataloged), await packet(reviewed));
});

test('catalog entries supply the API title, the definition file and component locations', () => {
  const name = (id: string) => cataloged.ingest.corpus.entities.find((e) => e.id === id)?.name;
  assert.equal(name('api:settlement-v1'), 'Settlement.v1', 'metadata.title names the API');
  assert.equal(name('component:settlement'), 'settlement', 'no title: metadata.name');
  assert.ok(cataloged.ingest.corpus.claims.some((k) => k.predicate === 'exposes' && k.subject === 'api:settlement-v1'), 'operations of the linked definition file');
  assert.ok(cataloged.ingest.corpus.claims.some((k) => k.predicate === 'interacts' && k.subject === 'component:checkout' && k.object === 'component:settlement'), 'code attributed by catalog location');
});

test('proofmesh#963: a catalog value holding "; " or quotes is read whole, never as another field', () => {
  const name = (id: string) => escaped.ingest.corpus.entities.find((e) => e.id === id)?.name;
  assert.equal(name('api:settlement-v1'), 'Settlement; v1 "EU"');
  assert.equal(name('component:settlement'), 'settlement', 'a title inside the lifecycle string is not the title');
});

test('signatureFields splits at "; " outside JSON strings (proofmesh FR10092)', () => {
  assert.deepEqual(signatureFields('location: services/a; title: Payments, the System'), { location: 'services/a', title: 'Payments, the System' });
  assert.deepEqual(signatureFields('lifecycle: "production; title: Payments"; location: a'), { lifecycle: 'production; title: Payments', location: 'a' });
  assert.deepEqual(signatureFields('title: "say \\"hi\\"; ok"'), { title: 'say "hi"; ok' });
  assert.deepEqual(signatureFields('title: A: B'), { title: 'A: B' });
  assert.deepEqual(signatureFields(''), {});
});
