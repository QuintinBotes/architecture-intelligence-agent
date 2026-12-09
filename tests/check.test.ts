// Issue #124: `archintel check` writes every rule of the run's target against its baseline as SARIF 2.1.0
// and fails only on a due rule the source breaks; a row that cannot be decided is review, never pass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { check } from '../src/workflows/check.ts';

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(async () => { await run.cleanup(); });

const ctx = (asOf?: string) => ({
  ingest: asOf ? { ...run.ingest, scenario: { ...run.ingest.scenario, asOf } } : run.ingest,
  authority: run.authority, principal: run.authority.principal('reviewer'),
});
const results = (s: Record<string, any>) => s.runs[0].results as Record<string, any>[];

test('SARIF 2.1.0: each gap row is a result; a change not yet due is a warning, undecidable rows are review', async () => {
  const r = await check(ctx());
  assert.equal(r.sarif.version, '2.1.0');
  assert.deepEqual(results(r.sarif).map((x) => [x.properties.classification, x.kind, x.level]), [
    ['changed', 'fail', 'warning'], ['unresolved-omission', 'review', 'none'], ['open-question', 'review', 'none'],
  ]);
  assert.deepEqual([r.errors, r.warnings, r.review, r.passed], [0, 1, 2, 0]);
  const change = results(r.sarif)[0];
  assert.deepEqual(change.locations[0].physicalLocation, { artifactLocation: { uri: 'checkout/pay.py' }, region: { startLine: 10, endLine: 14 } }, 'the source line, through the inferred claim\'s premises');
  assert.match(change.relatedLocations[0].physicalLocation.artifactLocation.uri, /^resolver:wiki-a\//, 'the decision record that states the rule');
  const ruleIds = new Set((r.sarif as Record<string, any>).runs[0].tool.driver.rules.map((x: { id: string }) => x.id));
  assert.ok(results(r.sarif).every((x) => ruleIds.has(x.ruleId)), 'every result names a declared rule');
});

test('once the target date has passed, the same change is an error', async () => {
  const r = await check(ctx('2030-01-01T00:00:00Z'));
  assert.equal(results(r.sarif)[0].level, 'error');
  assert.equal(r.errors, 1);
});

test('CLI: SARIF on stdout, exit 0 without due failures; a missing option is a usage error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-check-'));
  try {
    const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
    assert.equal(cli('ingest-fixture', '--ledger', join(dir, 'ledger')).status, 0);
    const ok = cli('check', '--ledger', join(dir, 'ledger'), '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(results(JSON.parse(ok.stdout)).length, 3);
    assert.match(ok.stderr, /0 failing, 1 not yet due, 2 to review, 0 passing/);
    const bad = cli('check', '--ledger', join(dir, 'ledger'), '--principal', 'reviewer');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /missing --authority/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
