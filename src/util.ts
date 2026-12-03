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

/** Every subprocess subcommand this process ran, for the no-external-action tests. */
export const commandLog: string[] = [];
