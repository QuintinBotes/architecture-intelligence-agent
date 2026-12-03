// Pattern catalog (ADR-009): versioned, namespaced records loaded as data. Capability gates live in
// catalog/gates.json, never in a card or in code; vendored cards are read-only, packs start describe-only.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseYAML } from '../vendor/unknot/yaml.mjs';
import { sha256, stableStringify } from './util.ts';

export type Gate = 'disabled' | 'experimental' | 'enabled';
export type Capability = 'describe' | 'detect' | 'recommend';
export type Capabilities = Record<Capability, Gate>;
export interface PatternRecord {
  id: string; // namespace/id
  version: string;
  name: string;
  category: string;
  problem: string;
  forces: string[];
  benefits: string[];
  liabilities: string[];
  preconditions: string[];
  contraindications: string[];
  alternatives: string[];
  references: string[];
  capabilities: Capabilities;
  source: { pack: string; digest: string };
}
export interface GateFile { version: 1; note?: string; defaults: Record<string, Partial<Capabilities>>; patterns: Record<string, Partial<Capabilities>> }

const ROOT = join(import.meta.dirname, '..');
const VENDOR = join(ROOT, 'vendor', 'unknot');
const GATES = join(ROOT, 'catalog', 'gates.json');
const PACKS = join(ROOT, 'catalog', 'packs');
const CARD_SCHEMA = JSON.parse(readFileSync(join(VENDOR, 'pattern-card.schema.json'), 'utf8')) as Schema;
const text = (x: unknown) => (typeof x === 'object' && x && 'description' in x ? String((x as { description: unknown }).description) : String(x));

export function loadGates(file = GATES): GateFile {
  const g = JSON.parse(readFileSync(file, 'utf8')) as GateFile;
  for (const [id, caps] of [...Object.entries(g.defaults), ...Object.entries(g.patterns)]) {
    for (const [cap, v] of Object.entries(caps)) {
      if (!['describe', 'detect', 'recommend'].includes(cap) || !['disabled', 'experimental', 'enabled'].includes(v)) throw new Error(`catalog/gates.json: ${id}.${cap} = ${v} is not a gate`);
    }
  }
  return g;
}
export function gatesFor(id: string, g: GateFile = loadGates()): Capabilities {
  const ns = id.split('/')[0];
  return { describe: 'disabled', detect: 'disabled', recommend: 'disabled', ...g.defaults['*'], ...g.defaults[ns], ...g.patterns[id] };
}

// ---- Card schema validator: only the JSON Schema keywords pattern-card.schema.json uses ----
type Schema = { [k: string]: unknown; $ref?: string; type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; required?: string[]; $defs?: Record<string, Schema>; if?: Schema; then?: Schema };
const typeOf = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v === 'object' ? 'object' : typeof v);
export function validateCard(card: unknown, root: Schema = CARD_SCHEMA): string[] {
  const errs: string[] = [];
  const check = (v: unknown, s: Schema, at: string): void => {
    if (s.$ref) {
      // shortcut: refs to sibling schema files Unknot did not vendor accept any value; vendor them to tighten.
      if (s.$ref.startsWith('#/$defs/')) check(v, root.$defs![s.$ref.slice(8)], at);
      return;
    }
    const t = typeOf(v);
    if (s.type && ![s.type].flat().includes(t)) return void errs.push(`${at || '/'}: expected ${s.type}, got ${t}`);
    if ('const' in s && v !== s.const) errs.push(`${at}: must equal ${JSON.stringify(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.includes(v)) errs.push(`${at}: must be one of ${s.enum.join(', ')}`);
    if (typeof v === 'string') {
      if (typeof s.minLength === 'number' && v.length < s.minLength) errs.push(`${at}: shorter than ${s.minLength}`);
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) errs.push(`${at}: does not match pattern ${s.pattern}`);
    }
    if (Array.isArray(v)) {
      if (typeof s.minItems === 'number' && v.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`);
      if (s.items) v.forEach((x, i) => check(x, s.items!, `${at}/${i}`));
    }
    if (t === 'object') {
      const o = v as Record<string, unknown>;
      for (const r of s.required ?? []) if (!(r in o)) errs.push(`${at}/${r}: required`);
      for (const [k, x] of Object.entries(o)) {
        if (s.properties?.[k]) check(x, s.properties[k], `${at}/${k}`);
        else if (s.additionalProperties === false) errs.push(`${at}/${k}: not allowed`);
      }
      if (s.if && s.then) {
        const before = errs.length;
        check(v, { ...s.if, type: undefined }, at);
        const matched = errs.length === before;
        errs.length = before;
        if (matched) check(v, s.then, at);
      }
    }
  };
  check(card, root, '');
  return errs;
}

function toRecord(ns: string, card: Record<string, unknown>, raw: string, pack: string, g: GateFile): PatternRecord {
  const arr = (k: string) => (Array.isArray(card[k]) ? (card[k] as unknown[]).map(text) : []);
  const id = `${ns}/${card.id}`;
  return {
    id, version: String(card.version ?? '0.0.0'), name: String(card.name ?? card.id),
    category: String(card.category ?? 'uncategorized'), problem: String(card.problem ?? ''),
    forces: arr('forces'), benefits: arr('benefits'), liabilities: [...arr('liabilities'), ...arr('introduced_complexity')],
    preconditions: arr('preconditions'), contraindications: arr('contraindications'),
    alternatives: [...arr('composes_with'), ...arr('conflicts_with')].map((x) => `${ns}/${x}`), references: arr('references'),
    capabilities: gatesFor(id, g), source: { pack, digest: sha256(raw) },
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('.yaml') ? [p] : [];
  });
}

export interface Rejected { file: string; reason: string }
/** Custom packs: `<dir>/<namespace>/*.yaml`, each card validated; invalid cards are rejected with a reason. */
export function loadPacks(dir: string, g: GateFile = loadGates()): { patterns: PatternRecord[]; rejected: Rejected[] } {
  const patterns: PatternRecord[] = [], rejected: Rejected[] = [];
  for (const ns of readdirSync(dir).sort().filter((n) => statSync(join(dir, n)).isDirectory())) {
    const rel = (p: string) => relative(ROOT, p);
    if (ns === 'unknot' || !/^[a-z0-9-]+$/.test(ns)) { rejected.push({ file: rel(join(dir, ns)), reason: `namespace "${ns}" is reserved or not [a-z0-9-]+` }); continue; }
    for (const file of readdirSync(join(dir, ns)).sort().filter((n) => n.endsWith('.yaml')).map((n) => join(dir, ns, n))) {
      const raw = readFileSync(file, 'utf8');
      let card: unknown;
      try { card = parseYAML(raw); } catch (e) { rejected.push({ file: rel(file), reason: `unparseable YAML: ${(e as Error).message}` }); continue; }
      const errs = validateCard(card);
      const id = (card as { id?: unknown })?.id;
      if (!errs.length && patterns.some((p) => p.id === `${ns}/${id}`)) errs.push(`/id: duplicate ${ns}/${id}`);
      if (errs.length) rejected.push({ file: rel(file), reason: errs.join('; ') });
      else patterns.push(toRecord(ns, card as Record<string, unknown>, raw, `${ns}@local`, g));
    }
  }
  return { patterns, rejected };
}

let cache: { patterns: PatternRecord[]; rejected: Rejected[] } | null = null;
function load() {
  if (cache) return cache;
  const g = loadGates();
  const vendored = walk(join(VENDOR, 'patterns')).flatMap((file) => {
    const raw = readFileSync(file, 'utf8');
    const card = parseYAML(raw) as Record<string, unknown> | null;
    return card && typeof card.id === 'string' ? [toRecord('unknot', card, raw, 'unknot@f3c06b82', g)] : [];
  });
  const packs = existsSync(PACKS) ? loadPacks(PACKS, g) : { patterns: [], rejected: [] };
  cache = { patterns: [...vendored, ...packs.patterns], rejected: packs.rejected };
  return cache;
}
export const loadCatalog = (): PatternRecord[] => load().patterns;
export const pattern = (id: string): PatternRecord | undefined => loadCatalog().find((p) => p.id === id);

// ---- Promotion (FR-002, FR-003): refused unless capability fixtures and held-out precision say so ----
export const FIXTURE_KINDS = ['positive', 'misleading-negative', 'insufficient', 'hybrid', 'unseen-naming'] as const;
export interface PromotionEvidence { fixtures: { kind: string; pass: boolean }[]; heldout: { predicted: boolean; actual: boolean }[] }
export function promotionCheck(cap: Capability, to: Gate, ev: PromotionEvidence): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (to === 'disabled' || cap === 'describe') return { ok: true, reasons };
  for (const kind of FIXTURE_KINDS) {
    const fx = ev.fixtures.filter((f) => f.kind === kind);
    if (!fx.length) reasons.push(`no ${kind} fixture for ${cap}`);
    else if (fx.some((f) => !f.pass)) reasons.push(`${kind} fixture fails for ${cap}`);
  }
  if (cap === 'detect' && to === 'enabled') {
    const predicted = ev.heldout.filter((h) => h.predicted), tp = predicted.filter((h) => h.actual).length;
    if (predicted.length < 20) reasons.push(`${predicted.length} held-out predictions; 20 required`);
    else if (tp / predicted.length < 0.9) reasons.push(`held-out precision ${((100 * tp) / predicted.length).toFixed(1)}%; 90% required`);
  }
  // shortcut: recommend promotion checks fixture kinds only; add its held-out bar when a recommender exists.
  return { ok: !reasons.length, reasons };
}

// ---- Release coverage report (SC-002): actual gate state, no clock, stable order ----
export function catalogReport(format: 'json' | 'md'): string {
  const { patterns, rejected } = load();
  const caps: Capability[] = ['describe', 'detect', 'recommend'];
  const totals = Object.fromEntries(caps.map((c) => [c, Object.fromEntries((['disabled', 'experimental', 'enabled'] as Gate[]).map((s) => [s, patterns.filter((p) => p.capabilities[c] === s).length]))]));
  const rows = [...patterns].sort((a, b) => (a.id < b.id ? -1 : 1)).map((p) => ({ id: p.id, version: p.version, pack: p.source.pack, capabilities: p.capabilities }));
  const report = { gateFile: { path: 'catalog/gates.json', digest: sha256(readFileSync(GATES)) }, totals, patterns: rows, rejectedPackCards: rejected };
  if (format === 'json') return stableStringify(report);
  return [
    '# Pattern catalog coverage', '', `Gate file \`catalog/gates.json\` ${report.gateFile.digest}. Actual state, not plans.`, '',
    '| Capability | disabled | experimental | enabled |', '|---|---|---|---|',
    ...caps.map((c) => `| ${c} | ${totals[c].disabled} | ${totals[c].experimental} | ${totals[c].enabled} |`), '',
    '| Pattern | Version | Describe | Detect | Recommend |', '|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.id} | ${r.version} | ${r.capabilities.describe} | ${r.capabilities.detect} | ${r.capabilities.recommend} |`),
    ...(rejected.length ? ['', '## Rejected pack cards', '', ...rejected.map((r) => `- ${r.file}: ${r.reason}`)] : []), '',
  ].join('\n');
}
