// One logical schema for both ledger implementations. Field names are the model's camelCase;
// columns are snake_case. Every table also has `tenant` and an insertion-order `seq`.
import type { Corpus } from '../model.ts';
import { AUDIT_FIELDS } from '../policy/audit.ts';

export interface Table {
  name: string;
  corpusKey?: keyof Corpus;
  key: string[]; // primary key fields after tenant
  unique?: string[]; // extra idempotency key after tenant
  fields: string[];
  json: string[];
  bool?: string[];
  /** Fields that may change after insert; all others are immutable (enforced by trigger). */
  mutable: string[];
  /** Fields left out of the model record when null (columns added by a later schema version). */
  optional?: string[];
  /** Written only by the purge role (feature 004); the application role may only read it. */
  purgeOnly?: boolean;
}

export const TABLES: Table[] = [
  // `parents` is the item's current authorization scope; it moves forward with the head (a moved page gets a fresh decision).
  { name: 'item', corpusKey: 'items', key: ['id'], unique: ['instance', 'nativeId'],
    fields: ['id', 'instance', 'nativeId', 'kind', 'parents', 'lifecycle', 'currentRevision'], json: ['parents'], mutable: ['lifecycle', 'currentRevision', 'parents'] },
  { name: 'revision', corpusKey: 'revisions', key: ['id'], unique: ['itemId', 'nativeRevision', 'parserVersion'],
    fields: ['id', 'itemId', 'nativeRevision', 'capturedAt', 'authoredAt', 'mediaType', 'bodyDigest', 'parserVersion', 'classification', 'sourceLocator', 'coverage', 'title', 'purgedAt'],
    json: [], mutable: ['purgedAt', 'title'] },
  { name: 'span', corpusKey: 'spans', key: ['id'], fields: ['id', 'revisionId', 'selector', 'quoteDigest', 'sourceLocator', 'text'], json: ['selector'], mutable: [], optional: ['text'] },
  { name: 'claim', corpusKey: 'claims', key: ['id'],
    fields: ['id', 'kind', 'subject', 'predicate', 'object', 'state', 'env', 'validFrom', 'validTo', 'evidence', 'premises', 'limitations', 'attrs', 'createdBy'],
    json: ['evidence', 'premises', 'limitations', 'attrs'], mutable: [] },
  { name: 'entity', corpusKey: 'entities', key: ['id'], fields: ['id', 'type', 'name'], json: [], mutable: [] },
  { name: 'snapshot', corpusKey: 'snapshots', key: ['id'], fields: ['id', 'scope', 'state', 'effectiveAt', 'revisionIds', 'label', 'redactedSinceCapture'],
    json: ['revisionIds'], bool: ['redactedSinceCapture'], mutable: ['redactedSinceCapture'] },
  { name: 'derivation', key: ['inputId', 'outputId', 'transformVersion'], fields: ['inputId', 'outputId', 'transformVersion', 'runId'], json: [], mutable: [] },
  { name: 'run', key: ['id'], fields: ['id', 'scenario', 'versions', 'limitations', 'baselineCommit'], json: ['scenario', 'versions', 'limitations'], mutable: [] },
  // Append-only, private-text-free audit trail (feature 005). Numbers ride as JSON to round-trip typed.
  { name: 'audit_event', key: ['id'], fields: [...AUDIT_FIELDS], json: ['epoch', 'ms', 'versions'], mutable: [] },
  // Worker state (feature 003). Upserted in the same transaction as the rows a page produced.
  { name: 'job', key: ['id'], fields: ['id', 'scope', 'phase', 'state', 'watermark', 'cursor', 'attempts', 'reasons'], json: ['reasons'],
    mutable: ['state', 'watermark', 'cursor', 'attempts', 'reasons'] },
  // Item handles and error classes only: never titles, paths or bodies.
  { name: 'quarantine', key: ['id'], fields: ['id', 'scope', 'itemId', 'revision', 'errorClass', 'attempts', 'firstSeen', 'lastSeen'], json: [],
    mutable: ['revision', 'errorClass', 'attempts', 'lastSeen'] },
  { name: 'coverage', key: ['id'], fields: ['id', 'scope', 'state', 'reason'], json: [], mutable: ['state', 'reason'] },
  // Feature 004. Deletion tombstones: an item handle, a reason class and two clocks, never private text. Never deleted.
  { name: 'tombstone', key: ['id'], fields: ['id', 'itemId', 'reasonClass', 'eventAt', 'capturedAt', 'epoch'], json: ['epoch'], mutable: [] },
  { name: 'purge_job', key: ['id'], fields: ['id', 'tombstoneId', 'state', 'stores', 'counts', 'verified', 'at'], json: ['stores', 'counts'],
    mutable: ['state', 'stores', 'counts', 'verified', 'at'], purgeOnly: true },
  { name: 'restore_fence', key: ['id'], fields: ['id', 'backupId', 'state', 'at'], json: [], mutable: ['state', 'at'], purgeOnly: true },
];

export const col = (f: string) => f.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
export const table = (name: string) => TABLES.find((t) => t.name === name)!;

/** Model record → column values (JSON encoded, booleans as 0/1, undefined as null). */
export function toRow(t: Table, rec: Record<string, unknown>): unknown[] {
  return t.fields.map((f) => {
    const v = rec[f];
    if (v === undefined || v === null) return t.bool?.includes(f) ? 0 : null;
    if (t.json.includes(f)) return JSON.stringify(v);
    if (t.bool?.includes(f)) return v ? 1 : 0;
    return v;
  });
}

/** Column values → model record; optional fields stay absent so records equal the originals. */
export function fromRow(t: Table, row: Record<string, unknown>, value = (f: string, v: unknown) => (t.json.includes(f) ? JSON.parse(String(v)) : v)): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of t.fields) {
    const v = row[col(f)];
    if (t.bool?.includes(f)) { if (Number(v)) out[f] = true; continue; }
    if (f === 'purgedAt' || (v == null && t.optional?.includes(f))) continue; // internal marker, or an absent optional field
    out[f] = v === null || v === undefined ? null : value(f, v);
  }
  return out;
}

/** Corpus fields whose values repeat across records: one copy is shared (#95). JSON values are shared frozen. */
const SHARED: Record<string, string[]> = {
  span: ['id', 'revisionId'], // span IDs are claims' evidence
  claim: ['kind', 'subject', 'predicate', 'object', 'state', 'env', 'premises', 'limitations', 'attrs', 'createdBy'],
  entity: ['id', 'type'], // entity IDs are the subjects and objects of claims
};
/** The SELECT that reads a span with its locator split off its revision's (`locator_suffix`, null when not derived). */
export const SPAN_SQL = `SELECT s.*, CASE WHEN substr(s.source_locator, 1, length(r.source_locator)) = r.source_locator
  THEN substr(s.source_locator, length(r.source_locator) + 1) END AS locator_suffix FROM span s LEFT JOIN revision r ON r.tenant = s.tenant AND r.id = s.revision_id`;

/**
 * `fromRow` for whole-corpus reads (#95). A large corpus repeats subjects, predicates, attrs and revision IDs millions
 * of times; each distinct value is held once. A span locator that is its revision's locator plus a suffix (SPAN_SQL)
 * is rebuilt from the shared revision locator, which V8 keeps as a two-part string instead of a full copy.
 * Records equal `fromRow`'s; shared JSON values are frozen, so a caller that edited one would fail loudly.
 */
export function corpusReader() {
  const strings = new Map<string, string>(), values = new Map<string, unknown>(), locators = new Map<string, string>();
  return (t: Table, row: Record<string, unknown>): Record<string, unknown> => {
    const shared = SHARED[t.name] ?? [];
    const out = fromRow(t, row, (f, v) => {
      const json = t.json.includes(f);
      // Evidence lists are unique per claim, but each span ID in them is already held by its span.
      if (f === 'evidence') return (JSON.parse(String(v)) as string[]).map((id) => strings.get(id) ?? id);
      if (!shared.includes(f)) return json ? JSON.parse(String(v)) : v;
      const map = json ? values : strings;
      if (!map.has(v as string)) map.set(v as string, json ? deepFreeze(JSON.parse(String(v))) : v);
      return map.get(v as string);
    });
    if (t.name === 'revision') locators.set(out.id as string, out.sourceLocator as string);
    const suffix = row.locator_suffix as string | null | undefined, prefix = locators.get(out.revisionId as string);
    if (t.name === 'span' && suffix != null && prefix !== undefined) out.sourceLocator = prefix + suffix;
    return out;
  };
}
const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
  return v;
};

/** Additive migrations. Version N's DDL is generated for the dialect by each implementation. */
export const SCHEMA_VERSION = 2; // 2: span.text (#84)
