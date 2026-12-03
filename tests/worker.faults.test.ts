// Feature 003 US3 (T09, R9): bounded failure. Deadlines hold, retries are bounded, failed items are
// quarantined one by one, coverage is published as partial and absence is never inferred.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { item, md, page, setup, snapshot, T } from './worker-helpers.ts';

const reads = (calls: { op: string; nativeId?: string }[], id: string) => calls.filter((c) => c.op === 'read' && c.nativeId === id).length;
const coverage = async (L: Parameters<typeof snapshot>[0]) => (await L.state(T, 'coverage')).map((c) => [c.state, c.reason]);

test('429 with Retry-After: at most 5 attempts, then only that item is quarantined and coverage is partial', async () => {
  const { o, L, fx, clock } = setup({ scope: 'git-a', faults: [{ on: 'read', kind: '429', nativeId: 'shop:checkout/pay.py', retryAfterMs: 2000 }] });
  const job = await runWorker(o);
  assert.equal(reads(fx.calls, 'shop:checkout/pay.py'), 5);
  assert.ok(clock.slept.length === 4 && clock.slept.every((ms) => ms >= 2000));
  const q = await L.state(T, 'quarantine');
  assert.deepEqual(q.map((x) => [x.errorClass, x.attempts]), [['rate-limited', '5']]);
  assert.doesNotMatch(JSON.stringify(q), /pay\.py|checkout/, 'quarantine holds handles, not paths');
  const c = await L.corpus(T);
  assert.equal(c.revisions.length, 5, 'the other five files are stored');
  assert.equal(c.items.find((i) => i.nativeId === 'shop:checkout/pay.py'), undefined);
  assert.deepEqual(await coverage(L), [['partial', 'rate-limited']]);
  assert.equal(job.state, 'done');
});

test('a transient 429 that clears is retried and leaves coverage complete', async () => {
  const { o, L } = setup({ scope: 'git-a', faults: [{ on: 'read', kind: '429', times: 2, retryAfterMs: 10 }, { on: 'discover', kind: '429', times: 1 }] });
  await runWorker(o);
  assert.equal((await L.corpus(T)).revisions.length, 6);
  assert.deepEqual(await coverage(L), [['complete', null]]);
});

test('a source that never answers: per-call timeout, bounded attempts, the job deadline holds', async () => {
  const { o, L, fx, clock } = setup({ scope: 'git-a', faults: [{ on: 'read', kind: 'timeout', nativeId: 'shop:checkout/pay.py' }] });
  const start = clock.now();
  await runWorker({ ...o, jobDeadlineMs: 2000 });
  assert.ok(reads(fx.calls, 'shop:checkout/pay.py') < 5, 'the deadline cut retries short');
  assert.ok(clock.now() - start <= 2000);
  assert.deepEqual((await L.state(T, 'quarantine')).map((x) => x.errorClass), ['timeout']);
  assert.deepEqual(await coverage(L), [['partial', 'timeout']]);
});

test('a 403 is never retried: the item is hidden and invalidated, not deleted', async () => {
  const { o, L, fx } = setup();
  await runWorker(o);
  const before = await item(L, '81');
  fx.faults.push({ on: 'read', kind: '403', nativeId: '81' });
  fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T00:00:00Z', ref: page('81', 8, '2026-12-02T00:00:00Z') }, () => md('x', 'Checkout calls settlement.'));
  const n = reads(fx.calls, '81');
  await runJob(o, 'incremental');
  assert.equal(reads(fx.calls, '81') - n, 1);
  assert.deepEqual(await item(L, '81'), { ...before, lifecycle: 'hidden' });
  assert.deepEqual(await coverage(L), [['partial', 'forbidden']]);
});

test('revocations are applied before content changes in the same page are read', async () => {
  const { o, L, fx } = setup({ pageSize: 10 });
  await runWorker(o);
  const order: string[] = [];
  const read = fx.read.bind(fx);
  fx.read = async (ref) => { order.push(`read:${ref.nativeId}`); return read(ref); };
  fx.faults.push({ on: 'read', kind: '429', nativeId: '81', times: 2 });
  fx.add('wiki-a', { op: 'upsert', at: '2026-12-02T00:00:00Z', ref: page('81', 8, '2026-12-02T00:00:00Z') }, () => md('x', 'Checkout calls settlement.'));
  fx.add('wiki-a', { op: 'revoke', at: '2026-12-02T00:00:01Z', ref: page('99', 1, '2026-11-10T09:00:00Z', 'space-SRE') });
  await runJob({ ...o, checkpoint: (c) => order.push(c) }, 'incremental');
  assert.ok(order.indexOf('revoked') >= 0 && order.indexOf('revoked') < order.indexOf('read:81'), order.join(' '));
  assert.equal((await item(L, '99')).lifecycle, 'hidden');
  assert.equal((await item(L, '81')).lifecycle, 'active');
});

test('an expired cursor restarts from the last durable watermark; the result equals an uninterrupted run', async () => {
  const changes = (fx: ReturnType<typeof setup>['fx']) => ['1', '2', '3'].forEach((d) =>
    fx.add('wiki-a', { op: 'upsert', at: `2026-12-0${d}T00:00:00Z`, ref: page('81', 7 + Number(d), `2026-12-0${d}T00:00:00Z`) }, () => md(`v${d}`, 'Checkout calls settlement.')));
  const clean = setup({ pageSize: 1 });
  await runWorker(clean.o);
  changes(clean.fx);
  await runJob(clean.o, 'incremental');

  const { o, L, fx } = setup({ pageSize: 1 });
  await runWorker(o);
  changes(fx);
  let committed = 0;
  await assert.rejects(runJob({ ...o, checkpoint: (c) => { if (c === 'committed' && ++committed === 2) throw new Error('killed'); } }, 'incremental'));
  const durable = (await L.state(T, 'job')).find((j) => j.phase === 'incremental')!;
  assert.ok(durable.cursor, 'a cursor was stored mid-pass');
  fx.faults.push({ on: 'changes', kind: 'expired', times: 1 });
  const mark = fx.calls.length;
  await runJob(o, 'incremental');
  const calls = fx.calls.slice(mark).filter((c) => c.op === 'changes');
  assert.equal(calls[0].cursor, durable.cursor, 'resumed with the stored cursor, which had expired');
  assert.equal(calls[1].cursor, undefined, 'then restarted without a cursor');
  assert.equal(calls[1].since, new Date(Date.parse(String(durable.watermark)) - 120_000).toISOString(), 'from the durable watermark less the overlap');
  assert.deepEqual((await snapshot(L)).corpus, (await snapshot(clean.L)).corpus);
});

test('oversize and malformed input is quarantined, never truncated or guessed', async () => {
  const { o, L } = setup({ scope: 'git-a', faults: [
    { on: 'read', kind: 'oversize', nativeId: 'shop:checkout/pay.py' }, { on: 'read', kind: 'malformed', nativeId: 'shop:settlement/app.py' }] });
  await runWorker(o);
  assert.deepEqual((await L.state(T, 'quarantine')).map((x) => [x.errorClass, x.attempts]), [['oversize', '1'], ['malformed', '1']]);
  const titles = (await L.corpus(T)).revisions.map((r) => r.title);
  assert.ok(!titles.includes('checkout/pay.py') && !titles.includes('settlement/app.py'));
  assert.deepEqual(await coverage(L), [['partial', 'malformed,oversize']]);
});

test('a truncated enumeration is recorded as partial, never as a complete tree', async () => {
  const { o, L } = setup({ scope: 'git-a', faults: [{ on: 'discover', kind: 'truncated', nativeId: 'shop:checkout/pay.py', times: 1 }] });
  await runWorker(o);
  assert.deepEqual(await coverage(L), [['partial', 'truncated']]);
  await runJob({ ...o, connector: setup({ scope: 'git-a', faults: [{ on: 'reconcile', kind: 'truncated', nativeId: 'shop:checkout/pay.py' }] }).fx }, 'reconcile');
  assert.ok((await L.corpus(T)).items.every((i) => i.lifecycle === 'active'), 'nothing hidden on a partial scan');
});
