// Worker-built ledgers (#25, #42): review runs on a ledger filled only by `worker run`, and ADR
// supersession declared in a later worker batch is applied against the ledger state.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { fixturePath, loadJson, type Scenario } from '../src/ingest.ts';
import { loadIngest } from '../src/ledger/port.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { md, page, setup, T } from './worker-helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const run = promisify(execFile);
const cli = (...args: string[]) => run(process.execPath, [CLI, ...args]);

test('review on a ledger populated only by the worker matches ingest-fixture: baseline and code facts (#25, #51)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-wl-'));
  const authority = join(import.meta.dirname, '..', 'fixtures', 'checkout', 'authority.json');
  const review = async (ledger: string, out: string) => {
    const { stdout } = await cli('review', '--ledger', ledger, '--authority', authority, '--principal', 'reviewer', '--out', out);
    assert.match(stdout, /^wrote \d+ files/);
    return Object.fromEntries(readdirSync(out).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(join(out, f), 'utf8'))]));
  };
  const worker = join(dir, 'worker');
  // Wiki first and last: the git scope's run context must hold whichever scope syncs last.
  for (const scope of ['wiki-a', 'git-a', 'wiki-a']) await cli('worker', 'run', '--ledger', worker, '--scope', scope);
  await cli('ingest-fixture', '--ledger', join(dir, 'fixture'));
  const [w, f] = [await review(worker, join(dir, 'w')), await review(join(dir, 'fixture'), join(dir, 'f'))];
  assert.equal(w['gaps.json'].abstained, null);
  // Claims list in ledger write order, and the worker's view also holds earlier revisions (so inputDigest differs).
  const byId = (g: { claims: { id: string }[] }) => ({ ...g, claims: [...g.claims].sort((a, b) => a.id.localeCompare(b.id)) });
  assert.deepEqual(byId(w['gaps.json']), byId(f['gaps.json']));
  assert.deepEqual(w['citations.json'], f['citations.json']);
  assert.deepEqual(w['manifest.json'].versions, f['manifest.json'].versions);
});

test('worker run refuses an unknown fixture scope as a usage error and writes nothing (#107)', async () => {
  const ledger = join(mkdtempSync(join(tmpdir(), 'archintel-wl-')), 'ledger');
  const e = await cli('worker', 'run', '--ledger', ledger, '--scope', 'nope').then(() => assert.fail('expected exit 2'), (e) => e);
  assert.equal(e.code, 2);
  assert.match(e.stderr, /^archintel: unknown scope nope/);
  assert.equal(existsSync(ledger), false, 'no ledger written');
});

test('an accepted ADR in a later worker batch removes the target it supersedes (#42)', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  await L.write(T, { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] },
    { id: 'run_t', scenario: {} as Scenario, versions: {}, limitations: [], baselineCommit: 'none' });
  const authority = new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
  const view = async () => authorizedView((await loadIngest(L, T)).corpus, authority.principal('reviewer'), new PolicyBroker(authority), ['retrieve']);
  const targets = async () => (await view()).snapshots.filter((s) => s.state === 'target').map((s) => s.label).sort();
  assert.deepEqual(await targets(), ['wiki-a page 81 v7']);
  const at = '2026-12-02T00:00:00Z';
  fx.add('wiki-a', { op: 'upsert', at, ref: page('120', 1, at) }, () => Buffer.from(
    '---\ntitle: ADR-12 Settlement by queue\nstatus: accepted\nsupersedes: wiki-a/81\n---\n# ADR-12 Settlement by queue\n\n## Decision\n\nCheckout publishes SettlementRequested.\n'));
  await runJob(o, 'incremental');
  assert.deepEqual(await targets(), ['wiki-a page 120 v1']);
});

test('the worker keeps the md2 limitations of pages it reads, scoped to the page revision (#76)', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  await L.write(T, { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] },
    { id: 'run_t', scenario: {} as Scenario, versions: {}, limitations: [], baselineCommit: 'none' });
  const at = '2026-12-02T00:00:00Z';
  fx.add('wiki-a', { op: 'upsert', at, ref: page('121', 1, at) }, () => md('ADR-13 Rollout', 'The rollout pace is still debated.'));
  const job = await runJob(o, 'incremental');
  const rev = (await L.corpus(T)).revisions.find((r) => r.sourceLocator === 'resolver:wiki-a/121/1')!;
  const kept = [{ text: 'resolver:wiki-a/121/1: 1 sentence in "Decision" was not interpreted (md2)', about: rev.id }];
  assert.deepEqual(job.limitations, kept);
  assert.deepEqual((await L.run(T))!.limitations, kept, 'joined to the latest run record');
});
