// Bounded retry (FR-003): at most 5 attempts, exponential backoff with seeded jitter, Retry-After
// as a floor, never sleeping past the job deadline. Only transient classes retry; 403 never does.
import { SourceError, TRANSIENT } from '../connectors/port.ts';
import { sha256 } from '../util.ts';

export interface Clock { now(): number; sleep(ms: number): Promise<void> }
export const systemClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export const MAX_ATTEMPTS = 5;
const BASE_MS = 500;
const CAP_MS = 60_000;

/** Wait before retrying after failed attempt `n` (1-based): equal jitter over 500 ms·2^(n-1), seeded. */
export function backoff(n: number, seed: string, retryAfterMs = 0): number {
  const window = Math.min(CAP_MS, BASE_MS * 2 ** (n - 1));
  const unit = parseInt(sha256(`${seed}:${n}`).slice(7, 15), 16) / 0x1_0000_0000;
  return Math.max(retryAfterMs, Math.round(window / 2 + (window / 2) * unit));
}

export interface RetryOptions { clock: Clock; seed: string; deadline: number; callTimeoutMs: number }

/** Run `fn` until it succeeds; on giving up, throws the last SourceError with `attempts` set. */
export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await timed(fn(), o.callTimeoutMs);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      e.attempts = n;
      if (!TRANSIENT.includes(e.errorClass) || n >= MAX_ATTEMPTS) throw e;
      const wait = backoff(n, o.seed, e.retryAfterMs);
      if (o.clock.now() + wait > o.deadline) throw e; // the job deadline holds
      await o.clock.sleep(wait);
    }
  }
}

function timed<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new SourceError('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}
