// Feature 003 US1 (T01, R1): crash-safe backfill and replay. The kill test runs the real CLI as a
// child process that exits at a named checkpoint, restarts it, and compares the whole ledger with
// an uninterrupted run.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { item, md, page, setup, snapshot } from './worker-helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const run = promisify(execFile);
const worker = (ledger: string, scope: string, killAt?: string) =>
  run(process.execPath, [CLI, 'worker', 'run', '--ledger', ledger, '--scope', scope], { env: { ...process.env, ARCHINTEL_KILL_AT: killAt ?? '' } })
    .then(() => 0, (e: { code: number }) => e.code);
const ledgerOf = async (dir: string) => { const L = new LocalLedger(dir); try { return await snapshot(L); } finally { await L.close(); } };

describe('kill at every checkpoint (SC-001)', () => {
  for (const scope of ['git-a', 'wiki-a']) {
    test(`${scope}: every kill-and-restart equals the uninterrupted run`, async () => {
      // The checkpoint sequence of an uninterrupted run, recorded in process.
      const { o } = setup({ scope });
      const names: string[] = [];
      const seen = new Map<string, number>();
      await runWorker({ ...o, checkpoint: (n) => { seen.set(n, (seen.get(n) ?? 0) + 1); names.push(`${n}#${seen.get(n)}`); } });
      assert.ok(names.filter((n) => n.startsWith('committed')).length >= 2, 'more than one page');

      const dir = mkdtempSync(join(tmpdir(), 'archintel-crash-'));
      assert.equal(await worker(join(dir, 'clean'), scope), 0);
      const clean = await ledgerOf(join(dir, 'clean'));
      assert.equal(clean.coverage[0].state, 'complete');

      const trials = names.map(async (at, i) => {
        const l = join(dir, `kill-${i}`);
        assert.equal(await worker(l, scope, at), 137, `killed at ${at}`);
        assert.equal(await worker(l, scope), 0);
        assert.deepEqual(await ledgerOf(l), clean, `restart after a kill at ${at}`);
      });
      await Promise.all(trials);
    });
  }
});

describe('replay and stale events (T01)', () => {
  test('the same batch processed twice: no duplicates, one head per item', async () => {
    const { o, L } = setup({ scope: 'wiki-a' });
    await runWorker(o);
    // An overlap wider than the whole feed makes each pass the same batch: every change, history included.
    await runJob({ ...o, overlapMs: 1e12 }, 'incremental');
    const once = await L.corpus('t1');
    await runJob({ ...o, overlapMs: 1e12 }, 'incremental');
    const twice = await L.corpus('t1');
    assert.deepEqual(twice, once);
    assert.equal(new Set(twice.items.map((i) => i.nativeId)).size, twice.items.length);
    assert.equal((await item(L, '81')).currentRevision, twice.revisions.find((r) => r.nativeRevision === '7')!.id);
  });

  test('a stale event for an older revision after a newer one keeps the newer head', async () => {
    const { o, L, fx } = setup({ scope: 'wiki-a' });
    await runWorker(o);
    const head = (await item(L, '81')).currentRevision;
    fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T00:00:00Z', ref: page('81', 5, '2026-08-01T00:00:00Z') }, () => md('Old', 'Checkout calls settlement synchronously.'));
    await runJob(o, 'incremental');
    const c = await L.corpus('t1');
    assert.ok(c.revisions.some((r) => r.nativeRevision === '5'), 'the older revision is kept as history');
    assert.equal((await item(L, '81')).currentRevision, head);
  });
});
