// Issue #125: decision records kept as Markdown in the Git repository. md2 runs over the files under the scenario's
// ADR directory, on the same file revisions and grants as the code; the accepted ones at the commit form one target.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { compare } from '../src/analysis.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { adrDir, fixturePath, loadJson, type Scenario } from '../src/ingest.ts';
import { scenarioSnapshots } from '../src/packet.ts';
import { check } from '../src/workflows/check.ts';

let run: FixtureRun;
before(async () => { run = await ingestFixture(fixturePath('git-adr')); });
after(async () => { await run.cleanup(); });
const ctx = (who = 'reviewer') => ({ ingest: run.ingest, authority: run.authority, principal: run.authority.principal(who) });

test('the scenario names the ADR directory in its own baseline repository; a wiki target names none', () => {
  assert.equal(adrDir(run.ingest.scenario), 'docs/adr');
  assert.equal(adrDir(loadJson<Scenario>(fixturePath('checkout', 'scenario.json'))), undefined);
});

test('one target snapshot of the accepted, unsuperseded records at the baseline commit', () => {
  const { baseline, target } = scenarioSnapshots(run.ingest, run.ingest.corpus);
  assert.equal(target!.scope, 'git-a/shop:docs/adr');
  const paths = target!.revisionIds.map((id) => run.ingest.corpus.revisions.find((r) => r.id === id)!.title);
  assert.deepEqual(paths, ['docs/adr/0007-settlement-async.md'], 'the proposed ADR-8 and the README are not targets');
  assert.ok(target!.revisionIds.every((id) => baseline!.revisionIds.includes(id)), 'the same file revisions as the code, under the same grant');
});

test('the same gap rows as the decision on a wiki page; target statements are never read as source facts', () => {
  const { baseline, target } = scenarioSnapshots(run.ingest, run.ingest.corpus);
  const rows = compare(run.ingest.corpus, baseline!, target!, run.ingest.scenario.asOf);
  assert.deepEqual(rows.map((r) => [r.classification, r.subject]), [
    ['changed', 'checkout → settlement'], ['unresolved-omission', 'Settlement.v1 route POST v1/settle'], ['open-question', 'checkout ownership'],
  ]);
  assert.match(rows[0].baseline.text, /^synchronous HTTP call inferred from source/);
});

test('check cites the decision record by repository path and line', async () => {
  const r = await check(ctx());
  const change = (r.sarif as Record<string, any>).runs[0].results[0];
  assert.deepEqual(change.relatedLocations[0].physicalLocation, { artifactLocation: { uri: 'docs/adr/0007-settlement-async.md' }, region: { startLine: 14, endLine: 14 } });
  assert.deepEqual(r.rules.map((x) => x.status), ['aspirational']);
});

test('a requester without the repository grant sees neither the code nor the decision records', async () => {
  await assert.rejects(check(ctx('outsider')), /No baseline and target snapshot/);
});
