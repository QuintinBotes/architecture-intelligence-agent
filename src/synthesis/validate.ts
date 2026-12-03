// Validates a model answer against the private `synthesize` contract (docs/data-and-api-contracts.md).
// Errors are codes, never model text, so a repair request cannot carry injected content back.
import type { ClaimKind } from '../model.ts';

export interface Assertion { kind: ClaimKind; text: string; premises: string[]; limitations: string[] }
export interface Synthesis { assertions: Assertion[]; options: string[]; questions: string[] }
/** Handles the model was sent, and which of them back observed (and observed production) claims. */
export interface HandleFacts { handles: Set<string>; observed: Set<string>; production: Set<string> }

export const MAX_OUTPUT = 64 * 1024, MAX_ITEMS = 20, MAX_TEXT = 600;
const KINDS: string[] = ['observed', 'declared', 'inferred', 'proposed'];
// URLs, Markdown links/images, HTML, Mermaid directives/comments, code fences, script schemes.
const ACTIVE = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\]\(|<\/?[a-z!?]|%%|```|\b(?:javascript|vbscript|data):/i;
const RUNTIME = /\b(?:in production|production traffic|at runtime|runtime|deployed|is running|live traffic)\b/i;
const HANDLE = /\bE\d+\b/g;

export function validateSynthesis(raw: string, facts: HandleFacts): { ok: true; value: Synthesis } | { ok: false; errors: string[] } {
  const errs = new Set<string>();
  const done = () => (errs.size ? { ok: false as const, errors: [...errs].sort() } : null);
  if (typeof raw !== 'string' || raw.length > MAX_OUTPUT) return { ok: false, errors: ['TOO_LONG'] };
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return { ok: false, errors: ['MALFORMED_JSON'] }; }

  const shape = (o: unknown, keys: string[]): o is Record<string, unknown> => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) { errs.add('BAD_TYPE'); return false; }
    if (Object.keys(o).some((k) => !keys.includes(k))) errs.add('EXTRA_FIELD');
    if (keys.some((k) => !(k in o))) errs.add('MISSING_FIELD');
    return true;
  };
  const list = (a: unknown): unknown[] => {
    if (!Array.isArray(a)) return (errs.add('BAD_TYPE'), []);
    if (a.length > MAX_ITEMS) errs.add('TOO_LONG');
    return a;
  };
  const text = (s: unknown): string => {
    if (typeof s !== 'string' || !s.trim()) return (errs.add('BAD_TYPE'), '');
    if (s.length > MAX_TEXT) errs.add('TOO_LONG');
    if (ACTIVE.test(s)) errs.add('ACTIVE_CONTENT');
    for (const h of s.match(HANDLE) ?? []) if (!facts.handles.has(h)) errs.add('UNKNOWN_HANDLE');
    return s;
  };

  if (!shape(v, ['assertions', 'options', 'questions'])) return done()!;
  for (const a of list(v.assertions)) {
    if (!shape(a, ['kind', 'text', 'premises', 'limitations'])) continue;
    if (!KINDS.includes(a.kind as string)) errs.add('BAD_KIND');
    const t = text(a.text);
    const premises = list(a.premises).map((p) => (typeof p === 'string' && facts.handles.has(p) ? p : (errs.add('UNKNOWN_HANDLE'), '')));
    list(a.limitations).forEach(text);
    if (a.kind !== 'proposed' && !premises.length) errs.add('NO_PREMISE');
    // Constitution II: observed needs observed evidence; runtime needs approved runtime evidence.
    if (a.kind === 'observed' && !premises.every((p) => facts.observed.has(p))) errs.add('UNSUPPORTED_OBSERVED');
    if ((a.kind === 'observed' || a.kind === 'inferred') && RUNTIME.test(t) && !premises.some((p) => facts.production.has(p))) errs.add('UNSUPPORTED_RUNTIME');
  }
  list(v.options).forEach(text);
  list(v.questions).forEach(text);
  return done() ?? { ok: true, value: v as unknown as Synthesis };
}
