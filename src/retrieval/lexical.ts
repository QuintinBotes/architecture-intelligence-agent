// queryEvidence (feature 006): lexical search over an authorized view (output of authorizedView).
// The index is built in memory from that view per request, and BM25 term statistics (N, document
// frequency, average length) come from the authorized documents only, so hidden documents cannot
// shift ranking, counts or truncation. A database full-text rank would read all rows' statistics.
//
// A span's searchable text is what the view holds about it: its revision title (on a wiki section span
// only when the page has no statement spans, #90), selector heading,
// item path, the visible claims it supports rendered as "subject predicate object" with entity
// names, and for a wiki section span its section text (#84; HTML comments are never stored).
import { sourceRef } from '../authz.ts';
import type { Claim, Corpus, Coverage, Revision, Selector, SourceItem, Span } from '../model.ts';
import { hid } from '../util.ts';
import { timed } from '../ops/metrics.ts';

export const MAX_LIMIT = 12;
/** Hits one revision may take before other revisions' hits fill the remaining slots (#85). */
export const PER_REVISION = 3;
const K1 = 1.2, B = 0.75;

export interface Envelope { schemaVersion: '1'; requestId: string; asOf: string; coverage: Coverage; partial: boolean }
export interface RequestContext {
  asOf: string; requestId?: string;
  /** Set when the source authority could not answer (authorityUnavailable): no hits must not read as "no evidence". */
  authorityUnavailable?: boolean;
}
export interface EvidenceRequest { concern: string; query?: string; snapshotId?: string; limit?: number }
export interface EvidenceHit {
  spanHandle: string; locator: string; selector: Selector; kind: string; scope: string; coverage: Coverage;
  title: string | null; snippet: string; score: number;
}
export interface EvidenceResult extends Envelope { matched: number; truncated: boolean; hits: EvidenceHit[] }

/** Hits are unique by this key: the locator plus the line range, since a section locator (#Heading:n) spans several lines (#85). */
export const placeKey = (locator: string, selector: Selector) => `${locator}|${selector.lines ?? ''}`;

/** Lowercase words; camelCase and any non-alphanumeric character split. Shared by index and query. */
export const tokenize = (text: string): string[] =>
  text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Deterministic request ID unless the caller injects one. */
export const requestId = (ctx: RequestContext, ...parts: unknown[]) => ctx.requestId ?? hid('req', ctx.asOf, ...parts);

export const queryEvidence = (view: Corpus, req: EvidenceRequest, ctx: RequestContext) => timed('query', () => queryEvidenceUntimed(view, req, ctx));

function queryEvidenceUntimed(view: Corpus, req: EvidenceRequest, ctx: RequestContext): EvidenceResult {
  const text = req.query ?? req.concern;
  const limit = Math.min(Math.max(Math.trunc(req.limit ?? MAX_LIMIT), 1), MAX_LIMIT);
  // A denied snapshot and a nonexistent one both leave no documents.
  const inScope = req.snapshotId === undefined ? null : new Set(view.snapshots.find((s) => s.id === req.snapshotId)?.revisionIds ?? []);
  const revs = new Map(view.revisions.map((r) => [r.id, r]));
  const items = new Map(view.items.map((i) => [i.id, i]));
  const names = new Map(view.entities.map((e) => [e.id, e.name]));
  // Claims per evidence span; a span's statements are rendered when it is indexed, never held for the whole view (#95).
  // Most spans support one claim: it is held without an array.
  const bySpan = new Map<string, Claim | Claim[]>();
  for (const k of view.claims) for (const e of k.evidence) { const ks = bySpan.get(e); bySpan.set(e, !ks ? k : Array.isArray(ks) ? (ks.push(k), ks) : [ks, k]); }
  const said = (span: Span) => [...new Set([bySpan.get(span.id) ?? []].flat().map((k) =>
    `${names.get(k.subject) ?? k.subject} ${k.predicate.replace(/_/g, ' ')} ${names.get(k.object) ?? k.object}`))].sort();

  // #90: statement spans carry the page title; a section span does only when its page has no statement
  // spans, so a title query does not return every section of a page in place of its statements.
  const stated = new Set(view.spans.filter((s) => s.text === undefined).map((s) => s.revisionId));
  // One pass: BM25 statistics count every document, but only documents holding a query term are kept (#95).
  const terms = [...new Set(tokenize(text))];
  const df = terms.map(() => 0);
  const docs: { span: Span; rev: Revision; item: SourceItem; len: number; tf: number[] }[] = [];
  let N = 0, total = 0;
  for (const span of view.spans) {
    if (inScope && !inScope.has(span.revisionId)) continue;
    const rev = revs.get(span.revisionId)!, item = items.get(rev.itemId)!;
    const title = span.text === undefined || !stated.has(rev.id) ? rev.title ?? '' : '';
    const tokens = tokenize([title, span.selector.heading ?? '', item.nativeId, ...said(span), span.text ?? ''].join(' '));
    N++; total += tokens.length;
    const tf = terms.map((t) => tokens.reduce((n, x) => n + (x === t ? 1 : 0), 0));
    if (!tf.some(Boolean)) continue;
    tf.forEach((f, i) => { if (f) df[i]++; });
    docs.push({ span, rev, item, len: tokens.length, tf });
  }
  const avg = total / (N || 1);
  const scored = docs.map((d) => {
    let score = 0;
    terms.forEach((_, i) => {
      const f = d.tf[i], n = df[i];
      if (f) score += Math.log(1 + (N - n + 0.5) / (n + 0.5)) * (f * (K1 + 1)) / (f + K1 * (1 - B + B * d.len / avg));
    });
    return { d, score };
  }).sort((a, b) => b.score - a.score || (a.d.span.id < b.d.span.id ? -1 : 1));

  // #85: one hit per place (the best-ranked span). Selection admits at most PER_REVISION hits per
  // revision, then fills any free slots from the skipped hits in rank order; hits stay in rank order.
  // #90: a section hit is dropped when a statement hit of its revision lies in its lines; the statement is the precise place.
  const stmts = scored.filter(({ d }) => d.span.text === undefined).map(({ d }) => d.span);
  const covers = (s: Span) => s.text !== undefined && stmts.some((t) => t.revisionId === s.revisionId && s.selector.lines![0] <= t.selector.lines![0] && t.selector.lines![0] <= s.selector.lines![1]);
  const seen = new Set<string>(), perRev = new Map<string, number>();
  const distinct = scored.filter(({ d }) => { const k = placeKey(d.span.sourceLocator, d.span.selector); return !covers(d.span) && !seen.has(k) && !!seen.add(k); });
  const first = new Set(distinct.filter(({ d }) => { const n = perRev.get(d.rev.id) ?? 0; perRev.set(d.rev.id, n + 1); return n < PER_REVISION; }));
  const keep = new Set([...first, ...distinct.filter((x) => !first.has(x))].slice(0, limit));
  // The cap applies after authorization; counts and truncation describe authorized matches only.
  const hits = distinct.filter((x) => keep.has(x)).map(({ d, score }) => ({
    spanHandle: d.span.id, locator: d.span.sourceLocator, selector: d.span.selector, kind: d.item.kind,
    scope: `${d.item.instance}/${sourceRef(view, d.rev).scope}`, coverage: d.rev.coverage, title: d.rev.title,
    snippet: said(d.span).join('; ') || d.span.text?.replace(/\s+/g, ' ').trim().slice(0, 200) || (d.rev.title ?? ''),
    score: Math.round(score * 1e6) / 1e6,
  }));
  const truncated = distinct.length > hits.length;
  const coverage: Coverage = ctx.authorityUnavailable ? 'unavailable'
    : !hits.length ? 'unsupported' : hits.some((h) => h.coverage !== 'supported') ? 'partial' : 'supported';
  return {
    schemaVersion: '1', requestId: requestId(ctx, 'queryEvidence', req.concern, text, req.snapshotId ?? null, limit), asOf: ctx.asOf,
    coverage, partial: truncated || coverage === 'partial' || coverage === 'unavailable', matched: scored.length, truncated, hits,
  };
}
