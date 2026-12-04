// Feature 009 SC-001 (T014): Backstage catalog entries, read by Proofmesh, name components and APIs in
// place of the reviewed mapping, and the checkout packet does not change.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { reviewPacket } from '../src/packet.ts';

const CATALOGED = ['component:checkout', 'component:settlement', 'api:settlement-v1'];
let work: string, reviewed: FixtureRun, cataloged: FixtureRun;
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'archintel-catalog-'));
  const dir = join(work, 'checkout');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  const m = loadJson<Mappings>(join(dir, 'mappings.json'));
  m.components = m.components.filter((x) => !CATALOGED.includes(x.id));
  m.apis = m.apis.filter((x) => !CATALOGED.includes(x.id));
  writeFileSync(join(dir, 'mappings.json'), JSON.stringify(m));
  [reviewed, cataloged] = [await ingestFixture(), await ingestFixture(dir)];
});
after(async () => { await reviewed.cleanup(); await cataloged.cleanup(); rmSync(work, { recursive: true, force: true }); });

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
