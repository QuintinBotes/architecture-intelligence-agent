// Source-verified authorization (ADR-006). Every query works on an authorized view built from
// live source decisions; hidden material is removed before any scoring, counting or traversal,
// so outputs are computed as if it did not exist.
import { MD_PARSER } from './extract/adr.ts';
import type { Claim, Corpus, Decision, Principal, Purpose, Revision } from './model.ts';
import type { PolicyBroker } from './policy/broker.ts';
import { principalOf } from './policy/identity.ts';
import { findById, mapLimit, PublicError } from './util.ts';

/** `audience`: a governed wiki export's approved groups (feature 010); [] = ungoverned, deny everyone. */
export interface SourceRef { instance: string; scope: string; nativeId: string; revision: string; isCurrent: boolean; audience?: string[] }

/** Item parent that carries a format-2 export audience; never parents[0], so a page's own parent cannot spoof it. */
export const AUDIENCE_PARENT = 'audience:';

/**
 * The port a real source implements through delegated reads (GitHub, Confluence). Only the policy broker
 * calls it. `request` identifies one request (the broker passes itself): a decision is shared only within it.
 */
export interface SourceAuthority {
  check(principal: Principal, ref: SourceRef, purpose: Purpose, request: object): Promise<Decision>;
  readonly epoch: number;
}

/**
 * A live authority's decisions, shared only within one request, so no positive grant is reused by a
 * later request (spec 005). Concurrent checks of one key in a request share one source call; an
 * answer older than `maxAgeMs` is asked again; failures are 'unknown'; a changed answer bumps the epoch.
 */
export class RequestDecisions {
  readonly #requests = new WeakMap<object, Map<string, { decision: Promise<Decision>; at: number }>>();
  readonly #last = new Map<string, Decision>(); // only to detect a change; never answers a check
  readonly #maxAgeMs: number;
  readonly #now: () => number;
  epoch = 1;
  constructor(maxAgeMs: number, now: () => number) { this.#maxAgeMs = maxAgeMs; this.#now = now; }

  get(request: object, key: string, ask: () => Promise<Decision>): Promise<Decision> {
    let memo = this.#requests.get(request);
    if (!memo) this.#requests.set(request, memo = new Map());
    const d = memo.get(key);
    if (d && this.#now() - d.at <= this.#maxAgeMs) return d.decision;
    const decision = ask().catch(() => 'unknown' as const).then((x) => {
      const prev = this.#last.get(key);
      this.#last.set(key, x);
      if (prev !== undefined && prev !== x) this.epoch++;
      return x;
    });
    memo.set(key, { decision, at: this.#now() });
    return decision;
  }
}

interface FixturePrincipal { subject: string; groups: string[]; purposes: Purpose[] }
interface FixtureGrant { instance: string; scope: string; groups: string[]; history?: boolean }
/** The issuer and audience bind tokens to this tenant; principals map immutable subjects to source groups. */
export interface AuthorityConfig { tenant: string; issuer: string; audience: string; principals: Record<string, FixturePrincipal>; grants: FixtureGrant[] }

/** Simulated source authority for synthetic fixtures; grants live outside the evidence. */
export class FixtureAuthority implements SourceAuthority {
  #cfg: AuthorityConfig;
  #epoch = 1;
  readonly calls: { subject: string; ref: SourceRef; purpose: Purpose; decision: Decision }[] = [];
  offline = false;
  constructor(cfg: AuthorityConfig) { this.#cfg = structuredClone(cfg); }
  get epoch() { return this.#epoch; }

  principal(name: string): Principal {
    const p = this.#cfg.principals[name];
    if (!p) throw new PublicError('UNAUTHENTICATED', 'Unknown principal');
    return principalOf(this.#cfg.tenant, this.#cfg.issuer, p.subject);
  }

  async check(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision> {
    const decision = this.#decide(principal, ref, purpose);
    this.calls.push({ subject: principal.subject, ref, purpose, decision });
    return decision;
  }

  #decide(principal: Principal, ref: SourceRef, purpose: Purpose): Decision {
    if (this.offline) return 'unknown';
    if (principal.tenant !== this.#cfg.tenant || principal.issuer !== this.#cfg.issuer) return 'deny';
    const p = Object.values(this.#cfg.principals).find((x) => x.subject === principal.subject);
    if (!p || !p.purposes.includes(purpose)) return 'deny';
    const grant = this.#cfg.grants.find((g) => g.instance === ref.instance && g.scope === ref.scope && g.groups.some((x) => p.groups.includes(x)));
    if (!grant) return 'deny';
    if (!ref.isCurrent && grant.history === false) return 'deny';
    // The source grant and the export's governed audience must both allow.
    if (ref.audience && !ref.audience.some((g) => p.groups.includes(g))) return 'deny';
    return 'allow';
  }

  /** Remove a group from a principal, as a source admin would; takes effect on the next check. */
  revokeGroup(name: string, group: string) {
    const p = this.#cfg.principals[name];
    p.groups = p.groups.filter((g) => g !== group);
    this.#epoch++;
  }
  revokeScope(instance: string, scope: string) {
    this.#cfg.grants = this.#cfg.grants.filter((g) => !(g.instance === instance && g.scope === scope));
    this.#epoch++;
  }
}

export function sourceRef(corpus: Corpus, rev: Revision): SourceRef {
  const item = findById(corpus.items, rev.itemId)!;
  const scope = item.kind === 'file' ? item.nativeId.split(':')[0] : item.parents[0];
  const aud = item.parents.slice(1).find((p) => p.startsWith(AUDIENCE_PARENT));
  return {
    instance: item.instance, scope, nativeId: item.nativeId, revision: rev.nativeRevision, isCurrent: item.currentRevision === rev.id,
    ...(aud && { audience: JSON.parse(aud.slice(AUDIENCE_PARENT.length)) as string[] }),
  };
}

/**
 * The final check before output: every ref allowed for every purpose. It runs in its own request scope,
 * so access removed since the view was built is denied here (spec 007 US3 AS2); no check starts after a refusal.
 */
export async function allowsAll(broker: PolicyBroker, principal: Principal, refs: SourceRef[], purposes: Purpose[]): Promise<boolean> {
  const recheck = broker.fresh();
  let ok = true;
  await mapLimit(refs, AUTHZ_CONCURRENCY, async (ref) => {
    for (const p of purposes) if (ok && !await recheck.allows(principal, ref, p)) ok = false;
  });
  return ok;
}

/** Revisions checked at once: live authorities cache per scope or coalesce, so a small bound keeps cache misses from flooding the source. */
const AUTHZ_CONCURRENCY = 16;

/** Decision counts from one authorizedView call. */
export interface AuthorityStats { decisions: number; unknown: number }
/**
 * True only when every decision was unknown: the authority itself is down. A partial count is never
 * exposed, because which items came back unknown could hint at items the principal cannot see.
 */
export const authorityUnavailable = (s: AuthorityStats) => s.decisions > 0 && s.unknown === s.decisions;

/**
 * The corpus as the principal may see it for every given purpose. Unknown decisions exclude
 * (fail closed). A claim survives only if all its evidence and all its premises survive.
 */
export async function authorizedView(corpus: Corpus, principal: Principal, broker: PolicyBroker, purposes: Purpose[], stats?: AuthorityStats): Promise<Corpus> {
  const candidates = corpus.revisions.filter((r) => r.coverage !== 'unavailable' && findById(corpus.items, r.itemId)?.lifecycle === 'active');
  const allowed = await mapLimit(candidates, AUTHZ_CONCURRENCY, async (r) => {
    for (const p of purposes) {
      const { result } = await broker.decide(principal, sourceRef(corpus, r), p);
      if (stats) { stats.decisions++; if (result === 'unknown') stats.unknown++; }
      if (result !== 'allow') return false;
    }
    return true;
  });
  const allowedRev = new Set(candidates.filter((_, i) => allowed[i]).map((r) => r.id));
  const spans = corpus.spans.filter((s) => allowedRev.has(s.revisionId));
  const spanIds = new Set(spans.map((s) => s.id));
  const byId = new Map(corpus.claims.map((k) => [k.id, k]));
  const memo = new Map<string, boolean>();
  const visible = (k: Claim, stack = new Set<string>()): boolean => {
    if (memo.has(k.id)) return memo.get(k.id)!;
    if (stack.has(k.id)) return false;
    stack.add(k.id);
    const ok = k.evidence.every((e) => spanIds.has(e)) && k.premises.every((p) => byId.has(p) && visible(byId.get(p)!, stack))
      && (k.evidence.length > 0 || k.premises.length > 0); // no ungrounded claims
    memo.set(k.id, ok);
    return ok;
  };
  const claims = corpus.claims.filter((k) => visible(k));
  const named = new Set(claims.flatMap((k) => [k.subject, k.object]));
  const revisions = corpus.revisions.filter((r) => allowedRev.has(r.id));
  const itemIds = new Set(revisions.map((r) => r.itemId));
  const view: Corpus = {
    items: corpus.items.filter((i) => itemIds.has(i.id)),
    revisions,
    spans,
    claims,
    entities: corpus.entities.filter((e) => named.has(e.id)),
    snapshots: corpus.snapshots
      .map((s) => ({ ...s, revisionIds: s.revisionIds.filter((r) => allowedRev.has(r)) }))
      .filter((s) => s.revisionIds.length > 0),
  };
  supersede(view); // inside the view, so a hidden or purged superseding record changes nothing (T13, #50)
  return view;
}

/**
 * md2/supersession: an accepted record's supersedes link removes the target snapshots of the record
 * (or page version) it supersedes. A proposed record's link is kept as a claim and changes nothing.
 * Applied to an authorized view only; on a raw corpus it would let records the requester cannot see interfere.
 */
export function supersede(c: Corpus) {
  const revOfSpan = new Map(c.spans.map((s) => [s.id, s.revisionId]));
  const rev = new Map(c.revisions.map((r) => [r.id, r]));
  const statusRevs = (subject: string) => c.claims.filter((k) => k.predicate === 'status' && k.subject === subject).flatMap((k) => rev.get(revOfSpan.get(k.evidence[0])!) ?? []);
  const gone = new Set<string>();
  for (const k of c.claims.filter((x) => x.createdBy === MD_PARSER && x.attrs.approval === 'accepted')) {
    if (k.predicate === 'supersedes') for (const r of statusRevs(k.object)) gone.add(r.id);
    if (k.predicate === 'supersedes_version') for (const r of statusRevs(k.subject)) if (r.nativeRevision === k.object) gone.add(r.id);
  }
  for (let i = c.snapshots.length - 1; i >= 0; i--) if (c.snapshots[i].state === 'target' && c.snapshots[i].revisionIds.some((r) => gone.has(r))) c.snapshots.splice(i, 1);
}

/**
 * One item's current revision by native ID. Denied and nonexistent throw the same public error;
 * only the internal audit tells them apart (FR-007, T13).
 */
export async function lookup(corpus: Corpus, principal: Principal, broker: PolicyBroker, instance: string, nativeId: string, purpose: Purpose): Promise<Revision> {
  const item = corpus.items.find((i) => i.instance === instance && i.nativeId === nativeId && i.lifecycle === 'active');
  const rev = item?.currentRevision ? findById(corpus.revisions, item.currentRevision) : undefined;
  if (rev && await broker.allows(principal, sourceRef(corpus, rev), purpose)) return rev;
  if (!rev) broker.audit?.record({ operation: 'lookup', principal, item: `${instance}|${nativeId}`, purpose, gate: 'absent' });
  throw new PublicError('NOT_FOUND', 'The requested item is not available to this requester.');
}
