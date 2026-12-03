// #55 (R9, feature 004): restore reconciles each scope through the connector `worker run` selects for it,
// so a page the source revoked or trashed after the backup stays hidden in the restored copy, and the copy
// opens only after a clean reconcile. Local synthetic sources only: no live site, no real token.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { AuthorityConfig } from '../src/authz.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { restore } from '../src/purge/restore.ts';
import { reconcileScopes, scopeWorker, type ConnectorConfig } from '../src/worker/scopes.ts';
import { runWorker } from '../src/worker/worker.ts';
import { CRAWLER, lookup, startConfluence } from './confluence-server.ts';
import { A, R, replayServer, shop, TOKEN } from './github-server.ts';
import { tmp } from './purge-helpers.ts';

const NOW = '2026-12-03T00:00:00Z';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

test('Confluence: pages revoked or trashed after the backup stay hidden; the copy opens only after a clean reconcile', async (t) => {
  const srv = await startConfluence();
  t.after(srv.close);
  process.env.ARCHINTEL_TEST_CONFLUENCE_TOKEN = CRAWLER;
  const scope = 'confluence:acme.x.test';
  const connectors: ConnectorConfig = {
    [scope]: { kind: 'confluence', site: 'acme.x.test', baseUrl: srv.base, spaces: ['1001', '1002'], lookup, tokenEnv: 'ARCHINTEL_TEST_CONFLUENCE_TOKEN' },
  };
  const dir = tmp();
  const L = new LocalLedger(join(dir, 'ledger'));
  t.after(() => L.close());
  const tenant = 'restore-cf';
  const worker = (s: string) => ({ ...scopeWorker(fixturePath('checkout'), L, s, dir, { connectors }), tenant });
  await runWorker(worker(scope)); // the state the backup holds
  const lifecycle = async () => Object.fromEntries((await L.corpus(tenant)).items.map((i) => [i.nativeId, i.lifecycle]));
  assert.deepEqual(await lifecycle(), { 2001: 'active', 2002: 'active', 2003: 'active', 2101: 'active' });

  srv.restrict('2101', ['nobody']); // revoked after the backup
  srv.trash('2003'); // deleted after the backup, and no worker logged it
  const log = join(dir, 'tombstones.log');
  const revalidate = () => reconcileScopes([scope], worker);

  srv.faults.push({ path: /^\/wiki\/api\/v2\/spaces\/1001\/pages/, status: 403 });
  const failed = await restore(L, tenant, { backupId: 'b1', log, now: NOW, revalidate });
  assert.equal(failed.state, 'replaying', 'a failed reconcile keeps the copy fenced');
  assert.deepEqual(failed.failures, [`reconcile ${scope}: failed (forbidden)`]);
  assert.deepEqual((await L.state(tenant, 'restore_fence')).map((f) => f.state), ['replaying']);

  srv.faults.length = 0;
  const ok = await restore(L, tenant, { backupId: 'b1', log, now: NOW, revalidate });
  assert.deepEqual([ok.state, ok.failures], ['open', []]);
  assert.deepEqual(await lifecycle(), { 2001: 'active', 2002: 'active', 2003: 'hidden', 2101: 'hidden' });
  assert.ok(srv.log.some((e) => e.url.includes('sort=id')), 'reconciled through the Confluence connector');
});

test('GitHub through the CLI: worker run and restore --connectors use the configured connector; a removed repository stays hidden', async (t) => {
  const srv = await replayServer();
  t.after(srv.close);
  const dir = tmp();
  const ledger = join(dir, 'ledger');
  const connectors = join(dir, 'connectors.json');
  writeFileSync(connectors, JSON.stringify({ 'gh-x': { kind: 'github', repos: [shop(A)], baseUrl: srv.base, tokenEnv: 'ARCHINTEL_TEST_GITHUB_TOKEN' } }));
  const env = { ...process.env, ARCHINTEL_TEST_GITHUB_TOKEN: TOKEN };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, [CLI, ...args], { env }).catch((e) => e);
  const tenant = loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')).tenant;
  const items = async () => {
    const L = new LocalLedger(ledger);
    try { return (await L.corpus(tenant)).items.map((i) => i.lifecycle); } finally { await L.close(); }
  };

  const w = await cli('worker', 'run', '--ledger', ledger, '--scope', 'gh-x', '--phase', 'backfill', '--connectors', connectors);
  assert.match(w.stdout, /^scope gh-x: backfill done/);
  assert.ok((await items()).length > 0 && (await items()).every((l) => l === 'active'));

  const restoreCli = () => cli('restore', '--ledger', ledger, '--tenant', tenant, '--tombstones', join(dir, 'tombstones.log'),
    '--backup', 'b1', '--scopes', 'gh-x', '--connectors', connectors);
  srv.set(`GET ${R}`, { status: 403, body: { message: 'Forbidden' } });
  const failed = await restoreCli();
  assert.equal(failed.code, 1, 'a failed reconcile keeps the copy fenced');
  assert.equal(JSON.parse(failed.stdout).state, 'replaying');

  srv.set(`GET ${R}`, { status: 404, body: { message: 'Not Found' } }); // removed from the installation after the backup
  const ok = await restoreCli();
  assert.equal(ok.code ?? 0, 0, ok.stderr);
  assert.deepEqual([JSON.parse(ok.stdout).state, JSON.parse(ok.stdout).failures], ['open', []]);
  assert.ok((await items()).every((l) => l === 'hidden'), 'every file of the removed repository is hidden');
});
