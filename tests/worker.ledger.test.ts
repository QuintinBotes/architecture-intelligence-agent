// Worker-built ledgers (#25, #42): review runs on a ledger filled only by `worker run`, and ADR
// supersession declared in a later worker batch is applied against the ledger state.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { fixturePath, loadJson, type Scenario } from '../src/ingest.ts';
import { loadIngest } from '../src/ledger/port.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { page, setup, T } from './worker-helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const run = promisify(execFile);
const cli = (...args: string[]) => run(process.execPath, [CLI, ...args]);

test('review runs on a ledger populated only by the worker (#25)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-wl-'));
  const ledger = join(dir, 'ledger');
  await cli('worker', 'run', '--ledger', ledger, '--scope', 'git-a');
  await cli('worker', 'run', '--ledger', ledger, '--scope', 'wiki-a');
  const out = join(dir, 'out');
  const { stdout } = await cli('review', '--ledger', ledger, '--authority', join(import.meta.dirname, '..', 'fixtures', 'checkout', 'authority.json'), '--principal', 'reviewer', '--out', out);
  assert.match(stdout, /^wrote \d+ files/);
  assert.ok(readdirSync(out).length > 1);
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
