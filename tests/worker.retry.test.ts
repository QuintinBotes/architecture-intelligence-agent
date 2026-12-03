// Feature 003 T004: bounded retry (FR-003, R9).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SourceError } from '../src/connectors/port.ts';
import { backoff, withRetry } from '../src/worker/retry.ts';
import { fakeClock } from './worker-helpers.ts';

const attemptsOf = (n: number) => (e: unknown) => e instanceof SourceError && e.attempts === n;

test('backoff is exponential, seeded and repeatable; Retry-After is a floor', () => {
  const a = [1, 2, 3, 4].map((n) => backoff(n, 's'));
  assert.deepEqual(a, [1, 2, 3, 4].map((n) => backoff(n, 's')));
  a.forEach((d, i) => assert.ok(d >= 250 * 2 ** i && d <= 500 * 2 ** i, `attempt ${i + 1}: ${d}`));
  assert.notDeepEqual(a, [1, 2, 3, 4].map((n) => backoff(n, 'other-seed')));
  assert.equal(backoff(1, 's', 7000), 7000);
});

test('a 429 is retried at most 5 times, waiting at least Retry-After (T09)', async () => {
  const clock = fakeClock();
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new SourceError('rate-limited', 1000); }, { clock, seed: 's', deadline: Infinity, callTimeoutMs: 50 }), attemptsOf(5));
  assert.equal(calls, 5);
  assert.equal(clock.slept.length, 4);
  assert.ok(clock.slept.every((ms) => ms >= 1000));
});

test('a 403 is never retried', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw new SourceError('forbidden'); }, { clock: fakeClock(), seed: 's', deadline: Infinity, callTimeoutMs: 50 }), attemptsOf(1));
  assert.equal(calls, 1);
});

test('retries stop before the job deadline would pass (T09)', async () => {
  const clock = fakeClock();
  const deadline = clock.now() + 25_000;
  await assert.rejects(withRetry(async () => { throw new SourceError('rate-limited', 10_000); }, { clock, seed: 's', deadline, callTimeoutMs: 50 }), attemptsOf(3));
  assert.ok(clock.now() <= deadline);
});

test('a call that never answers times out and is retried', async () => {
  let n = 0;
  const v = await withRetry(() => (++n === 1 ? new Promise<string>(() => {}) : Promise.resolve('ok')), { clock: fakeClock(), seed: 's', deadline: Infinity, callTimeoutMs: 5 });
  assert.deepEqual([v, n], ['ok', 2]);
});
