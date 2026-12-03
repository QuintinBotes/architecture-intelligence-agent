// Pattern catalog (ADR-009): versioned, namespaced records loaded as data. Capability gates are
// set by this product, never by a card; imported cards start describe-only.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseYAML } from '../vendor/unknot/yaml.mjs';
import { sha256 } from './util.ts';

export type Gate = 'disabled' | 'experimental' | 'validated' | 'deprecated';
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
  capabilities: { describe: Gate; detect: Gate; recommend: Gate };
  source: { pack: string; digest: string };
}

const VENDOR = join(import.meta.dirname, '..', 'vendor', 'unknot', 'patterns');
const text = (x: unknown) => (typeof x === 'object' && x && 'description' in x ? String((x as { description: unknown }).description) : String(x));

function walk(dir: string): string[] {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('.yaml') ? [p] : [];
  });
}

let cache: PatternRecord[] | null = null;
export function loadCatalog(): PatternRecord[] {
  if (cache) return cache;
  cache = walk(VENDOR).flatMap((file) => {
    const raw = readFileSync(file, 'utf8');
    const card = parseYAML(raw) as Record<string, unknown> | null;
    if (!card || typeof card.id !== 'string') return [];
    const arr = (k: string) => (Array.isArray(card[k]) ? (card[k] as unknown[]).map(text) : []);
    return [{
      id: `unknot/${card.id}`, version: String(card.version ?? '0.0.0'), name: String(card.name ?? card.id),
      category: String(card.category ?? 'uncategorized'), problem: String(card.problem ?? ''),
      forces: arr('forces'), benefits: arr('benefits'), liabilities: [...arr('liabilities'), ...arr('introduced_complexity')],
      preconditions: arr('preconditions'), contraindications: arr('contraindications'),
      alternatives: [...arr('composes_with'), ...arr('conflicts_with')].map((x) => `unknot/${x}`), references: arr('references'),
      capabilities: { describe: 'experimental', detect: 'disabled', recommend: 'disabled' },
      source: { pack: 'unknot@f3c06b82', digest: sha256(raw) },
    } satisfies PatternRecord];
  });
  return cache;
}

export const pattern = (id: string): PatternRecord | undefined => loadCatalog().find((p) => p.id === id);
