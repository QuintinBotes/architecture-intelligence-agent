// #60: a ledger filled only by `worker run --connectors` (the local GitHub replay server and the Confluence
// mock) reviews as the fixture-built one does, given a reviewed mappings file and a scenario naming the
// baseline and the target. The run context names its source (configuration file, connector versions),
// never a token. Local synthetic sources only: no live site, no real token.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fixturePath, type Scenario } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { CRAWLER, startConfluence } from './confluence-server.ts';
import { B, replayServer, shop, TOKEN } from './github-server.ts';
import { tmp } from './purge-helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const HOSTS = join(import.meta.dirname, 'test-hosts.ts');
const TENANT = 'live-x';
const CF = 'confluence:acme.x.test';

test('review serves a ledger filled only from configured GitHub and Confluence scopes, with Proofmesh code facts (#60)', async (t) => {
  const [gh, cf] = [await replayServer(), await startConfluence()];
  t.after(() => Promise.all([gh.close(), cf.close()]));
  const dir = tmp();
  const ledger = join(dir, 'ledger');
  const file = (name: string, v: unknown) => { writeFileSync(join(dir, name), JSON.stringify(v)); return join(dir, name); };
  const connectors = file('connectors.json', {
    'gh-x': { kind: 'github', repos: [shop(B)], baseUrl: gh.base, tokenEnv: 'ARCHINTEL_TEST_GITHUB_TOKEN' },
    [CF]: { kind: 'confluence', site: 'acme.x.test', baseUrl: cf.base, spaces: ['1001', '1002'], tokenEnv: 'ARCHINTEL_TEST_CONFLUENCE_TOKEN' },
  });
  const scenario = file('scenario.json', {
    asOf: '2026-12-03T00:00:00Z', concern: 'Did checkout adopt the asynchronous settlement decision?',
    // A GitHub repository is named by its immutable ID, as its items are.
    baseline: { label: 'x-test/shop at the pinned commit', instance: 'gh-x', repo: '1001', ref: B, env: 'source-only' },
    target: { label: 'ADR-7 Settlement requests v2', instance: CF, page: '2001', version: 2 },
    impactSubject: 'component:checkout',
  } satisfies Scenario);
  const authority = file('authority.json', {
    tenant: TENANT, issuer: 'https://idp.x.test', audience: 'archintel-review',
    principals: { reviewer: { subject: 'sub-0001', groups: ['eng'], purposes: ['retrieve', 'cite', 'export'] } },
    grants: [{ instance: 'gh-x', scope: '1001', groups: ['eng'] }, { instance: CF, scope: 'space:1001', groups: ['eng'] }, { instance: CF, scope: 'space:1002', groups: ['eng'] }],
  });
  const env = { ...process.env, ARCHINTEL_TEST_GITHUB_TOKEN: TOKEN, ARCHINTEL_TEST_CONFLUENCE_TOKEN: CRAWLER };
  const cli = async (...args: string[]) => {
    const r = await promisify(execFile)(process.execPath, ['--import', HOSTS, CLI, ...args], { env }).catch((e) => e);
    assert.equal(r.code ?? 0, 0, r.stderr);
    return r.stdout as string;
  };
  const sync = (scope: string) => cli('worker', 'run', '--ledger', ledger, '--scope', scope, '--connectors', connectors,
    '--tenant', TENANT, '--mappings', fixturePath('checkout', 'mappings.json'), '--scenario', scenario);

  // Confluence first and last: the GitHub scope's run context must hold whichever scope syncs last.
  for (const s of [CF, 'gh-x', CF]) assert.match(await sync(s), new RegExp(`^scope ${s}: incremental done`));

  const out = join(dir, 'review');
  assert.match(await cli('review', '--ledger', ledger, '--authority', authority, '--principal', 'reviewer', '--out', out), /^wrote \d+ files/);
  const files = Object.fromEntries(readdirSync(out).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(join(out, f), 'utf8'))]));
  const packetFiles = (d: string) => readdirSync(d).filter((f) => !f.startsWith('.')).sort();
  assert.deepEqual(packetFiles(out), packetFiles(join(import.meta.dirname, 'golden', 'review')), 'the same packet files as the fixture-built review');
  assert.equal(files['gaps.json'].abstained, null, 'baseline and target are both found');
  assert.ok(files['gaps.json'].rows.length > 0);

  const L = new LocalLedger(ledger);
  t.after(() => L.close());
  const run = (await L.run(TENANT))!;
  assert.equal(run.baselineCommit, B);
  assert.deepEqual(run.scenario, JSON.parse(readFileSync(scenario, 'utf8')));
  // Proofmesh ran on the pinned GitHub blobs: no "no code facts" limitation, its version and spans are recorded.
  assert.ok(run.versions.proofmesh, 'Proofmesh version recorded');
  assert.ok(!run.limitations.some((l) => /no Proofmesh code facts/.test(l.text)));
  const corpus = await L.corpus(TENANT);
  const snap = corpus.snapshots.find((s) => s.scope === 'gh-x/1001')!;
  assert.ok(snap && corpus.revisions.filter((r) => snap.revisionIds.includes(r.id)).every((r) => r.nativeRevision === B), 'baseline recorded under the GitHub commit');
  assert.ok(snap.revisionIds.length > 0);
  // The source: the configuration file by digest and each connector's version; never a token.
  assert.match(run.versions.connectors, /^connectors\.json sha256:[0-9a-f]{64}$/);
  assert.equal(run.versions['connector:gh-x'], 'github1');
  assert.equal(run.versions[`connector:${CF}`], 'confluence-cloud-v2/1');
  const all = JSON.stringify(run) + Object.values(files).map((f) => JSON.stringify(f)).join('');
  for (const secret of [TOKEN, CRAWLER]) assert.ok(!all.includes(secret), 'no token in the run context or the packet');
});
