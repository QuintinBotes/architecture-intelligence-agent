// Review workflows (feature 012): typed, template-only operations. Each runs authorize → build →
// recheck on the authorized view, as reviewPacket does, so hidden material never shapes an answer.
import { claimsIn } from '../analysis.ts';
import { allowsAll, authorizedView, sourceRef, type SourceAuthority } from '../authz.ts';
import type { Ingest } from '../ingest.ts';
import type { Claim, ClaimKind, ClaimState, Corpus, Coverage, Principal, Purpose, Revision, Selector, Snapshot } from '../model.ts';
import type { AuditLog } from '../policy/audit.ts';
import { PolicyBroker } from '../policy/broker.ts';
import { safe } from '../render.ts';
import { impactPaths, type EdgePath } from '../retrieval/edges.ts';
import { placeKey, queryEvidence, requestId, tokenize, type Envelope } from '../retrieval/lexical.ts';
import { findById, byKey, PublicError } from '../util.ts';

export interface WorkflowContext {
  ingest: Ingest; authority: SourceAuthority; principal: Principal; audit?: AuditLog;
  hooks?: { beforeFinalCheck?: () => void };
}

/** Answers need retrieve + cite; drafts meant to leave as files also need export. */
export const READ: Purpose[] = ['retrieve', 'cite'];
export const DRAFT: Purpose[] = ['retrieve', 'cite', 'export'];

/** Build from the authorized view, then recheck every view revision; recompute on change, else fail closed. */
export async function authorized<T>(ctx: WorkflowContext, purposes: Purpose[], build: (view: Corpus) => T): Promise<T> {
  const { corpus } = ctx.ingest;
  for (let attempt = 0; attempt < 3; attempt++) {
    const broker = new PolicyBroker(ctx.authority, ctx.audit); // per attempt: a recompute asks the source again
    const view = await authorizedView(corpus, ctx.principal, broker, purposes);
    const out = build(view);
    ctx.hooks?.beforeFinalCheck?.();
    if (await allowsAll(broker, ctx.principal, view.revisions.map((r) => sourceRef(corpus, r)), purposes)) return out;
  }
  throw new PublicError('UNAVAILABLE', 'Authorization changed repeatedly during the request; nothing was produced.');
}

export const envelope = (ctx: WorkflowContext, op: string, args: unknown, coverage: Coverage, partial = false): Envelope =>
  ({ schemaVersion: '1', requestId: requestId({ asOf: ctx.ingest.scenario.asOf }, op, args), asOf: ctx.ingest.scenario.asOf, coverage, partial });

export const nameOf = (view: Corpus, id: string) => findById(view.entities, id)?.name ?? id;

/** Text safe for Markdown and quoted Mermaid labels: no brackets, quotes, directives, URLs or schemes. */
export const inert = (s: string) =>
  safe(s).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, ' ').replace(/\b(?:javascript|vbscript|data):/gi, ' ').replace(/\*/g, '').replace(/\s+/g, ' ').trim();

/** Span IDs behind claims, premises included. */
export function spanIndex(view: Corpus): (claimIds: string[]) => string[] {
  const byId = new Map(view.claims.map((k) => [k.id, k]));
  return (ids) => {
    const out = new Set<string>(), seen = new Set<string>();
    const walk = (id: string) => {
      const k = byId.get(id);
      if (!k || seen.has(id)) return;
      seen.add(id);
      k.evidence.forEach((e) => out.add(e));
      k.premises.forEach(walk);
    };
    ids.forEach(walk);
    return [...out].sort();
  };
}

export interface Statement {
  claimId: string; text: string; kind: ClaimKind; state: ClaimState; env: string; approval?: string;
  limitations: string[]; evidence: string[];
}
export interface Sections {
  sourceEvidence: Statement[]; declaredIntent: Statement[];
  deployedBehavior: { known: boolean; text: string; observations: Statement[] };
  cited: string[];
  /** Per capped list (sourceEvidence, declaredIntent, observations; history adds revisions): authorized matches before the cap. */
  matched: Record<string, number>; truncated: Record<string, boolean>;
}

/** Per-list cap for ask and history, as queryEvidence caps hits: lists keep their deterministic order, then the first MAX_LIST. */
export const MAX_LIST = 50;
const anyTruncated = (t: Record<string, boolean>) => Object.values(t).some(Boolean);

const NO_RUNTIME = new Set(['source-only', 'unspecified']);
/** Source evidence, declared intent and runtime observations kept apart; runtime unknown unless observed. */
function sections(view: Corpus, claims: Claim[]): Sections {
  const spans = spanIndex(view);
  const st = (ks: Claim[]) => ks.map((k): Statement => ({
    claimId: k.id,
    text: `${nameOf(view, k.subject)} ${k.predicate.replace(/_/g, ' ')} ${nameOf(view, k.object)}${k.attrs.style ? ` (${k.attrs.style}${k.attrs.via ? ` via ${nameOf(view, k.attrs.via)}` : ''})` : ''}`,
    kind: k.kind, state: k.state, env: k.env, ...(k.attrs.approval ? { approval: k.attrs.approval } : {}), limitations: k.limitations, evidence: spans([k.id]),
  })).sort(byKey((s) => `${s.text}|${s.claimId}`));
  const runtime = claims.filter((k) => k.kind === 'observed' && !NO_RUNTIME.has(k.env));
  const rt = new Set(runtime);
  const source = claims.filter((k) => k.state === 'current' && (k.kind === 'observed' || k.kind === 'inferred') && !rt.has(k));
  const src = new Set(source);
  const declared = claims.filter((k) => !rt.has(k) && !src.has(k));
  const all = { sourceEvidence: st(source), declaredIntent: st(declared), observations: st(runtime) };
  const out = { sourceEvidence: all.sourceEvidence.slice(0, MAX_LIST), declaredIntent: all.declaredIntent.slice(0, MAX_LIST), observations: all.observations.slice(0, MAX_LIST) };
  const matched = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.length]));
  return {
    sourceEvidence: out.sourceEvidence, declaredIntent: out.declaredIntent,
    deployedBehavior: {
      known: runtime.length > 0, observations: out.observations,
      text: runtime.length ? 'Only the runtime observations listed describe deployed behavior, each for its stated environment.'
        : 'Unknown: no approved runtime observation is in visible evidence, so what is deployed and how it behaves is not known.',
    },
    cited: [...new Set(Object.values(out).flat().flatMap((s) => s.evidence))].sort(),
    matched, truncated: Object.fromEntries(Object.entries(matched).map(([k, n]) => [k, n > MAX_LIST])),
  };
}

const coverageOf = (view: Corpus, cited: string[]): Coverage => {
  if (!cited.length) return 'unsupported';
  const revs = new Set(view.spans.filter((s) => cited.includes(s.id)).map((s) => s.revisionId));
  return view.revisions.some((r) => revs.has(r.id) && r.coverage !== 'supported') ? 'partial' : 'supported';
};

// ---- ask: evidence-cited Q&A (T02, R2) ----

const STOP = new Set('what which who whom whose how why when where is are was were be been does do did the a an of in on at to for by with and or it its this that there today now currently run runs running deployed production prod live'.split(' '));
const RUNTIME_Q = /\b(production|prod|deployed|runtime|running|live|today|now)\b/i;
const RUNTIME_EVIDENCE = 'An approved runtime observation (inventory or trace) for the named environment and time.';

export interface Answer extends Envelope, Sections { question: string; abstained: string | null; wouldAnswer: string[] }

export function ask(ctx: WorkflowContext, req: { question: string }): Promise<Answer> {
  return authorized(ctx, READ, (view) => {
    const terms = [...new Set(tokenize(req.question).filter((t) => !STOP.has(t)))];
    const res = terms.length ? queryEvidence(view, { concern: req.question, query: terms.join(' ') }, { asOf: ctx.ingest.scenario.asOf }) : null;
    // Hits are unique by place (#85): every authorized span at a hit's place is evidence there.
    const places = new Set(res?.hits.map((h) => placeKey(h.locator, h.selector)) ?? []);
    const hit = new Set(view.spans.filter((x) => places.has(placeKey(x.sourceLocator, x.selector))).map((x) => x.id));
    const spans = spanIndex(view);
    // Current-state answers use current revisions only; earlier versions are for historyAsOf.
    const current = claimsIn(view, { revisionIds: view.revisions.filter((r) => sourceRef(view, r).isCurrent).map((r) => r.id) } as Snapshot);
    const s = sections(view, current.filter((k) => spans([k.id]).some((x) => hit.has(x))));
    const abstained = s.cited.length ? null : 'No authorized evidence answers this question.';
    const wouldAnswer = abstained
      ? [`A source revision, decision record or catalog entry that names ${terms.length ? terms.join(', ') : 'the subject of the question'}.`, ...(RUNTIME_Q.test(req.question) ? [RUNTIME_EVIDENCE] : [])]
      : !s.deployedBehavior.known && RUNTIME_Q.test(req.question) ? [RUNTIME_EVIDENCE] : [];
    const coverage = coverageOf(view, s.cited);
    return { ...envelope(ctx, 'ask', req.question, coverage, coverage === 'partial' || !!res?.truncated || anyTruncated(s.truncated)), question: req.question, abstained, wouldAnswer, ...s };
  });
}

// ---- historyAsOf: only revisions effective then and still authorized (US3) ----

export interface History extends Envelope, Sections {
  at: string; revisions: { instance: string; item: string; revision: string; authoredAt: string }[]; limitations: string[];
}

export function historyAsOf(ctx: WorkflowContext, req: { asOf: string }): Promise<History> {
  const at = Date.parse(req.asOf);
  if (Number.isNaN(at)) throw new PublicError('BAD_REQUEST', 'asOf must be an ISO date or time.');
  return authorized(ctx, READ, (view) => {
    const latest = new Map<string, Revision>();
    for (const r of view.revisions) {
      if (!r.authoredAt || Date.parse(r.authoredAt) > at) continue;
      const cur = latest.get(r.itemId);
      if (!cur || Date.parse(r.authoredAt) > Date.parse(cur.authoredAt!) || (r.authoredAt === cur.authoredAt && r.id > cur.id)) latest.set(r.itemId, r);
    }
    const effective = [...latest.values()];
    const s = sections(view, claimsIn(view, { revisionIds: effective.map((r) => r.id) } as Snapshot));
    const all = effective.map((r) => {
      const ref = sourceRef(view, r);
      return { instance: ref.instance, item: ref.nativeId, revision: r.nativeRevision, authoredAt: r.authoredAt! };
    }).sort(byKey((r) => `${r.instance}|${r.item}`));
    const limitations = [
      ...(view.revisions.some((r) => !r.authoredAt) ? ['Revisions without an authored time are left out.'] : []),
      'Authorization is today\'s: a revision visible then but not now is not used.',
    ];
    const matched = { ...s.matched, revisions: all.length }, truncated = { ...s.truncated, revisions: all.length > MAX_LIST };
    return {
      ...envelope(ctx, 'historyAsOf', req.asOf, coverageOf(view, s.cited), anyTruncated(truncated)),
      at: req.asOf, revisions: all.slice(0, MAX_LIST), limitations, ...s, matched, truncated,
    };
  });
}

// ---- impactOf: visible directed consumers, declared owners, inferred clients apart (T04, R4) ----

export interface ImpactPathOut { nodes: string[]; names: string[]; predicates: string[]; claimIds: string[]; evidence: string[] }
export interface Impact extends Envelope {
  entityId: string; maxHops: number; supported: ImpactPathOut[]; inferredClients: ImpactPathOut[];
  owners: { entity: string; name: string; team: string; claimId: string; evidence: string[] }[];
  ownerUnknown: string[]; limitations: string[]; cited: string[];
}

export function impactOf(ctx: WorkflowContext, req: { entityId: string; maxHops?: number }): Promise<Impact> {
  return authorized(ctx, READ, (view) => {
    const res = impactPaths(view, { entityId: req.entityId, direction: 'in', maxHops: req.maxHops }, { asOf: ctx.ingest.scenario.asOf });
    const spans = spanIndex(view);
    const path = (p: EdgePath): ImpactPathOut => {
      const claimIds = p.edges.map((e) => e.claimId);
      return { nodes: p.nodes, names: p.nodes.map((n) => nameOf(view, n)), predicates: p.edges.map((e) => e.predicate), claimIds, evidence: spans(claimIds) };
    };
    const reached = [...new Set(res.paths.flatMap((p) => p.nodes.slice(1)))].sort();
    const owners = reached.flatMap((e) => view.claims.filter((k) => k.predicate === 'owned_by' && k.subject === e)
      .map((k) => ({ entity: e, name: nameOf(view, e), team: nameOf(view, k.object), claimId: k.id, evidence: spans([k.id]) })));
    const supported = res.paths.filter((p) => !p.inferred).map(path), inferredClients = res.paths.filter((p) => p.inferred).map(path);
    const cited = [...new Set([...supported, ...inferredClients, ...owners].flatMap((x) => x.evidence))].sort();
    return {
      ...envelope(ctx, 'impactOf', [req.entityId, res.maxHops], res.coverage), entityId: req.entityId, maxHops: res.maxHops, supported, inferredClients, owners,
      ownerUnknown: reached.filter((e) => !owners.some((o) => o.entity === e)).map((e) => nameOf(view, e)).sort(),
      limitations: [`Coverage is limited to evidence visible to the requester, within ${res.maxHops} hops.`, 'Static and declared evidence; runtime consumers are not observed.', 'Inferred clients rest on inference rules and are listed apart from supported paths.'],
      cited,
    };
  });
}

// ---- resolveCitation: authorized span or one generic unavailable (T06, T13) ----

export interface Citation {
  spanHandle: string; instance: string; item: string; revision: string; isCurrent: boolean;
  bodyDigest: string; selector: Selector; quoteDigest: string; locator: string; parser: string;
}

/** Rechecks requester, source, revision and purpose now; denied and nonexistent give the same error. */
export async function resolveCitation(ctx: WorkflowContext, req: { opaqueHandle: string; purpose: Purpose }): Promise<Citation> {
  if (!DRAFT.includes(req.purpose)) throw new PublicError('BAD_REQUEST', 'purpose must be retrieve, cite or export.');
  const broker = new PolicyBroker(ctx.authority, ctx.audit);
  const c = ctx.ingest.corpus;
  const span = findById(c.spans, req.opaqueHandle);
  const rev = span && findById(c.revisions, span.revisionId);
  const item = rev && findById(c.items, rev.itemId);
  if (span && rev && item && item.lifecycle === 'active' && rev.coverage !== 'unavailable') {
    const ref = sourceRef(c, rev);
    if (await allowsAll(broker, ctx.principal, [ref], [...new Set<Purpose>(['retrieve', req.purpose])])) {
      return {
        spanHandle: span.id, instance: ref.instance, item: ref.nativeId, revision: ref.revision, isCurrent: ref.isCurrent,
        bodyDigest: rev.bodyDigest, selector: span.selector, quoteDigest: span.quoteDigest, locator: span.sourceLocator, parser: rev.parserVersion,
      };
    }
  } else broker.audit?.record({ operation: 'lookup', principal: ctx.principal, item: req.opaqueHandle, purpose: req.purpose, gate: 'absent' });
  throw new PublicError('NOT_FOUND', 'The requested citation is not available to this requester.');
}
