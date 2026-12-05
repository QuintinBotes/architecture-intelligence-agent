import { createHash } from 'node:crypto';

export const sha256 = (data: string | Uint8Array): string =>
  'sha256:' + createHash('sha256').update(data).digest('hex');

/** Short deterministic ID from parts; collisions are scoped by tenant tables' primary keys. */
export const hid = (prefix: string, ...parts: unknown[]): string =>
  prefix + '_' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

/** JSON with sorted object keys, so equal values serialize to equal bytes. */
export function stableStringify(value: unknown, indent = 2): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as object).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = norm(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value), null, indent) + '\n';
}

/** Canonical decoded text: UTF-8, LF newlines. Selectors refer to this form. */
export const canonicalText = (bytes: Uint8Array): string =>
  new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');

/** 1-based inclusive line slice of canonical text. */
export function lineSlice(text: string, start: number, end: number): string {
  return text.split('\n').slice(start - 1, end).join('\n');
}

export const byKey = <T>(key: (t: T) => string) => (a: T, b: T): number => {
  const x = key(a), y = key(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

export class PublicError extends Error {
  // Messages are shown to callers; they must never name hidden items.
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A CLI usage error: the CLI prints `reason` before the usage text and exits 2 (#108). */
export function usageError(reason: string): never { throw new PublicError('USAGE', reason); }

/** Every subprocess subcommand this process ran, for the no-external-action tests. */
export const commandLog: string[] = [];

const idIndexes = new WeakMap<readonly { id: string }[], { len: number; map: Map<string, { id: string }> }>();
/**
 * The first element with this id, as `arr.find((x) => x.id === id)` gives, from an index cached per array (#81).
 * The index is rebuilt when the array's length changes; arrays are never edited in place after they are read.
 */
export function findById<T extends { id: string }>(arr: readonly T[], id: string): T | undefined {
  let ix = idIndexes.get(arr);
  if (!ix || ix.len !== arr.length) {
    const map = new Map<string, T>();
    for (const x of arr) if (!map.has(x.id)) map.set(x.id, x);
    idIndexes.set(arr, ix = { len: arr.length, map });
  }
  return ix.map.get(id) as T | undefined;
}

/** `f` over `xs` with at most `limit` calls in flight; results in input order. */
export async function mapLimit<T, R>(xs: T[], limit: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  const worker = async () => { while (next < xs.length) { const i = next++; out[i] = await f(xs[i]); } };
  await Promise.all(Array.from({ length: Math.min(limit, xs.length) }, worker));
  return out;
}
