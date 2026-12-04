// 011 pattern catalog gates (R8, T08): FR-001..FR-005, SC-001, SC-002.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { parseYAML } from '../vendor/unknot/yaml.mjs';
import { authorizedView } from '../src/authz.ts';
import { catalogReport, gatesFor, loadCatalog, loadGates, loadPacks, promotionCheck, validateCard, type GateFile } from '../src/catalog.ts';
import { ingestFixture } from '../src/demo.ts';
import { detect, evaluateFixtures, type Facts } from '../src/detect.ts';
import { PolicyBroker } from '../src/policy/broker.ts';

const ROOT = join(import.meta.dirname, '..');
const PUBSUB = 'unknot/messaging.publish-subscribe';
const FIX = join(ROOT, 'fixtures', 'patterns', 'messaging.publish-subscribe');
const fixture = (name: string) => JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8')) as Facts & { kind: string; expect: { result: string; hypotheses: string[] } };
const keys = (d: ReturnType<typeof detect>) => d.hypotheses.map((h) => `${h.state} ${h.scope} ${h.status}`).sort();

describe('FR-001 gates live in the gate file, not in cards or code', () => {
  test('vendored cards: describe experimental, detect/recommend disabled, pub/sub detect experimental', () => {
    const cat = loadCatalog();
    assert.equal(cat.filter((p) => p.id.startsWith('unknot/')).length, 266);
    const cqrs = cat.find((p) => p.id === 'unknot/distributed.cqrs')!;
    assert.deepEqual(cqrs.capabilities, { describe: 'experimental', detect: 'disabled', recommend: 'disabled' });
    assert.deepEqual(gatesFor(PUBSUB), { describe: 'experimental', detect: 'experimental', recommend: 'disabled' });
  });

  test('gates are independent per capability', () => {
    const g: GateFile = { version: 1, defaults: { '*': { describe: 'disabled', detect: 'disabled', recommend: 'disabled' } }, patterns: { 'x/a': { recommend: 'experimental' } } };
    assert.deepEqual(gatesFor('x/a', g), { describe: 'disabled', detect: 'disabled', recommend: 'experimental' });
  });

  test('a gate file with an unknown state is refused, not read as enabled', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'archintel-gates-')), 'gates.json');
    writeFileSync(f, JSON.stringify({ version: 1, defaults: {}, patterns: { [PUBSUB]: { detect: 'validated' } } }));
    assert.throws(() => loadGates(f), /not a gate/);
  });

  test('every vendored card passes the card schema validator (read-only, unchanged)', () => {
    const dir = join(ROOT, 'vendor', 'unknot', 'patterns');
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.yaml'));
    assert.equal(files.length, 266);
    for (const f of files) assert.deepEqual(validateCard(parseYAML(readFileSync(join(dir, f), 'utf8'))), [], f);
  });
});

describe('T08 / SC-001 no forced match (publish-subscribe detector)', () => {
  for (const name of ['positive', 'misleading-negative', 'insufficient', 'hybrid', 'unseen-naming', 'unknown']) {
    test(`${name} fixture gives its expected outcome`, () => {
      const f = fixture(name);
      const d = detect(f, PUBSUB);
      assert.equal(d.result, f.expect.result);
      assert.deepEqual(keys(d), f.expect.hypotheses);
      for (const h of d.hypotheses) assert.ok(h.evidence.length, 'every hypothesis cites claims');
    });
  }

  test('misleading CQRS-like and event-like names over CRUD: no match, facts intact, CQRS not supported', () => {
    const f = fixture('misleading-negative');
    const before = JSON.stringify(f);
    assert.equal(detect(f, PUBSUB).result, 'no-match');
    assert.equal(JSON.stringify(f), before, 'detection never edits facts');
    const cqrs = 'unknot/distributed.cqrs';
    assert.equal(detect(f, cqrs).result, 'not-supported');
  });

  test('hybrid: coexisting hypotheses, each with evidence; the match carries counterevidence', () => {
    const d = detect(fixture('hybrid'), PUBSUB);
    const m = d.hypotheses.find((h) => h.status === 'match')!;
    assert.deepEqual(m.evidence, ['k1', 'k2', 'k3']);
    assert.deepEqual(m.counterevidence, ['k4'], 'synchronous call between the same components');
    assert.ok(d.hypotheses.some((h) => h.status === 'abstain'));
    assert.equal(d.gate, 'experimental');
  });

  test('names alone never decide: renaming every entity leaves the result unchanged', () => {
    for (const name of ['positive', 'misleading-negative', 'hybrid']) {
      const f = fixture(name);
      const renamed = { ...f, entities: f.entities.map((e, i) => ({ ...e, name: `n${i}` })) };
      assert.deepEqual(detect(renamed, PUBSUB), detect(f, PUBSUB));
    }
  });

  test('runs over the checkout authorized view: one visible subscriber, so it abstains', async () => {
    const run = await ingestFixture();
    try {
      const view = await authorizedView(run.ingest.corpus, run.authority.principal('reviewer'), new PolicyBroker(run.authority), ['retrieve', 'cite']);
      const d = detect(view, PUBSUB);
      assert.equal(d.result, 'abstain');
      assert.ok(d.hypotheses.every((h) => h.status === 'abstain' && h.state === 'target'));
    } finally { await run.cleanup(); }
  });
});

describe('US2 capability gates and promotion (FR-002, FR-003)', () => {
  test('disabled detect reports not supported, never absent or no-match', () => {
    const disabled: GateFile = { version: 1, defaults: { '*': { describe: 'experimental', detect: 'disabled', recommend: 'disabled' } }, patterns: {} };
    const d = detect(fixture('positive'), PUBSUB, disabled);
    assert.equal(d.result, 'not-supported');
    assert.deepEqual(d.hypotheses, []);
    assert.match(d.limitations.join(' '), /not supported/);
    assert.doesNotMatch(JSON.stringify(d), /absent/);
    assert.equal(detect(fixture('positive'), 'nope/unknown').result, 'not-supported');
  });

  const allKinds = ['positive', 'misleading-negative', 'insufficient', 'hybrid', 'unseen-naming'].map((kind) => ({ kind, pass: true }));
  const heldout = (n: number, wrong: number) => Array.from({ length: n }, (_, i) => ({ predicted: true, actual: i >= wrong }));

  test('promotion refused without all five capability fixture kinds, or with a failing one', () => {
    const r = promotionCheck('detect', 'experimental', { fixtures: allKinds.slice(0, 4), heldout: [] });
    assert.equal(r.ok, false);
    assert.match(r.reasons.join(' '), /unseen-naming/);
    assert.equal(promotionCheck('detect', 'experimental', { fixtures: [...allKinds.slice(1), { kind: 'positive', pass: false }], heldout: [] }).ok, false);
    assert.equal(promotionCheck('detect', 'experimental', { fixtures: allKinds, heldout: [] }).ok, true);
  });

  test('detect enabled refused below 20 held-out predictions or 90% precision', () => {
    assert.equal(promotionCheck('detect', 'enabled', { fixtures: allKinds, heldout: heldout(19, 0) }).ok, false);
    assert.equal(promotionCheck('detect', 'enabled', { fixtures: allKinds, heldout: heldout(20, 3) }).ok, false); // 85%
    assert.equal(promotionCheck('detect', 'enabled', { fixtures: allKinds, heldout: heldout(20, 2) }).ok, true); // 90%
  });

  test('pub/sub fixtures all pass, but with no held-out set enable is refused', () => {
    const ev = evaluateFixtures(PUBSUB);
    assert.ok(ev.fixtures.every((f) => f.pass), JSON.stringify(ev.fixtures));
    assert.equal(promotionCheck('detect', 'experimental', ev).ok, true);
    const r = promotionCheck('detect', 'enabled', ev);
    assert.equal(r.ok, false);
    assert.match(r.reasons.join(' '), /0 held-out predictions/);
  });

  test('every gate above disabled in catalog/gates.json passes its promotion check', () => {
    const g = loadGates();
    for (const p of loadCatalog()) {
      for (const cap of ['detect', 'recommend'] as const) {
        const to = gatesFor(p.id, g)[cap];
        if (to === 'disabled') continue;
        const r = promotionCheck(cap, to, evaluateFixtures(p.id));
        assert.ok(r.ok, `${p.id} ${cap}=${to}: ${r.reasons.join('; ')}`);
      }
    }
  });
});

describe('SC-002 release coverage report from gate state', () => {
  test('JSON lists actual D/E/R per pattern and is deterministic', () => {
    const a = catalogReport('json'), b = catalogReport('json');
    assert.equal(a, b);
    const r = JSON.parse(a);
    assert.equal(r.patterns.length, 266);
    assert.deepEqual(r.patterns.find((p: { id: string }) => p.id === PUBSUB).capabilities, gatesFor(PUBSUB));
    assert.deepEqual(r.totals.detect, { disabled: 265, experimental: 1, enabled: 0 });
    assert.match(r.gateFile.digest, /^sha256:|^[0-9a-f]{64}$/);
  });

  test('Markdown and the CLI subcommand', () => {
    assert.match(catalogReport('md'), /\| unknot\/messaging\.publish-subscribe \| 1\.0\.0 \| experimental \| experimental \| disabled \|/);
    const out = execFileSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'catalog', 'report', '--format', 'json'], { encoding: 'utf8' });
    assert.equal(out, catalogReport('json'));
  });
});

describe('US3 / FR-005 custom packs', () => {
  const { patterns, rejected } = loadPacks(join(ROOT, 'fixtures', 'patterns', 'packs'));

  test('a valid card loads namespaced and describe-only', () => {
    assert.deepEqual(patterns.map((p) => p.id), ['acme/edge.regional-relay']);
    assert.deepEqual(patterns[0].capabilities, { describe: 'experimental', detect: 'disabled', recommend: 'disabled' });
    assert.ok(patterns[0].contraindications.some((c) => /direct-to-cloud/.test(c)), 'disqualifiers kept');
  });

  test('invalid cards are rejected with a reason', () => {
    const why = Object.fromEntries(rejected.map((r) => [r.file.split('/').pop(), r.reason]));
    assert.match(why['missing-problem.yaml'], /problem.*required/);
    assert.match(why['bad-id-and-extra-field.yaml'], /\/id.*pattern/);
    assert.match(why['bad-id-and-extra-field.yaml'], /run.*not allowed/);
  });

  test('the vendored namespace cannot be claimed by a pack', () => {
    const r = loadPacks(join(ROOT, 'vendor'));
    assert.deepEqual(r.patterns, []);
    assert.match(r.rejected.map((x) => x.reason).join(' '), /reserved|namespace/);
  });
});
