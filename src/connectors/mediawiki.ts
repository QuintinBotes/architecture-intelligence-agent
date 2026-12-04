// MediaWiki connector (feature 010 US2, #24): read-only over the Action API (api.php), one
// allowlisted site and allowlisted namespace IDs. Built and tested against synthetic responses in
// Action API shape (tests/mediawiki-server.ts); live use is blocked on an approved test wiki and its source owner.
// Identity: instance `mediawiki:<site>` + page ID; revision = revision ID; section = the md2 heading
// selector over mw1 text; scope = `ns:<id>`. Redirect pages are never items, and a move keeps the page
// ID, so identity follows the page. Deleted or suppressed revision text is never read or served.
import type { LookupFunction } from 'node:net';
import type { SourceAuthority, SourceRef } from '../authz.ts';
import { wikitextToText } from '../extract/wikitext.ts';
import type { Decision, Principal, Purpose } from '../model.ts';
import { byKey, PublicError } from '../util.ts';
import { iso, statusError, what, who, type AuthorityOptions, type TokenProvider } from './confluence.ts';
import { httpGet, protocolAllowed, retryAfterMs } from './http.ts';
import { SourceError, type Access, type Capabilities, type Change, type Connector, type ItemRef, type Page } from './port.ts';

export const MAX_BYTES = 1024 * 1024;
const MAX_HISTORY_PAGES = 20; // per page per sync; beyond it the sync is reported partial

export interface MediaWikiConfig {
  site: string; // e.g. wiki.x.test; with the page ID it is the item identity
  baseUrl?: string; // the api.php URL; default https://<site>/w/api.php
  namespaces: number[]; // allowlisted namespace IDs, in sync order
  pageSize?: number; timeoutMs?: number;
  lookup?: LookupFunction; // tests only: resolve .test names to the local server
}

interface MwRevision { revid: number; timestamp: string; suppressed?: boolean; texthidden?: boolean; slots?: { main?: { contentmodel?: string; content?: unknown; texthidden?: boolean } } }
interface MwPage { pageid: number; ns: number; title?: string; missing?: boolean; redirect?: boolean; revisions?: MwRevision[] }
interface MwBody { error?: { code?: unknown }; continue?: Record<string, unknown>; query?: { pages?: MwPage[]; badrevids?: unknown } }

const ID = /^\d{1,20}$/;
const LIST_CONTINUE = new Set(['gapcontinue', 'continue']);
/** Revision-deleted or suppressed text: flagged by MediaWiki whether or not the caller could see it. */
const hidden = (v: MwRevision) => !!(v.suppressed || v.texthidden || v.slots?.main?.texthidden);

/** The site's GET-only Action API client: one fixed URL, query parameters only; MediaWiki reports most errors with status 200. */
class Api {
  readonly cfg: MediaWikiConfig;
  readonly base: URL;
  readonly ns: Set<number>;
  constructor(cfg: MediaWikiConfig) {
    this.cfg = cfg;
    this.base = new URL(cfg.baseUrl ?? `https://${cfg.site}/w/api.php`);
    this.ns = new Set(cfg.namespaces);
    if (!protocolAllowed(this.base) || this.base.search || !cfg.namespaces.length || !cfg.namespaces.every((n) => Number.isInteger(n) && n >= 0)) {
      throw new PublicError('CONFIG', 'MediaWiki needs an https api.php URL and at least one allowlisted namespace ID');
    }
  }

  async get(params: Record<string, string | number>, auth: TokenProvider): Promise<MwBody> {
    let authorization: string;
    try { authorization = await auth.authorization(); } catch { throw new SourceError('forbidden'); }
    const u = new URL(this.base);
    u.search = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) }).toString();
    const r = await httpGet(u, {
      allowedHosts: [this.base.hostname], headers: { authorization, accept: 'application/json' },
      timeoutMs: this.cfg.timeoutMs ?? 30_000, maxBytes: 4 * MAX_BYTES, lookup: this.cfg.lookup,
    });
    if (r.status !== 200) throw statusError(r.status, r.headers);
    let body: MwBody;
    try { body = JSON.parse(r.body.toString('utf8')); } catch { throw new SourceError('malformed'); }
    if (!body || typeof body !== 'object') throw new SourceError('malformed');
    const code = body.error ? String(body.error.code) : '';
    if (code === 'ratelimited' || code === 'maxlag') throw new SourceError('rate-limited', retryAfterMs(r.headers));
    if (/denied|permission|badaccess|mwoauth|notloggedin/.test(code)) throw new SourceError('forbidden');
    if (code || (body.query?.pages !== undefined && !Array.isArray(body.query.pages))) throw new SourceError('malformed');
    return body;
  }
}

export class MediaWikiConnector implements Connector {
  readonly instance: string;
  readonly #api: Api;
  readonly #creds: TokenProvider;
  readonly #authority?: SourceAuthority;
  readonly #pageSize: number;
  constructor(cfg: MediaWikiConfig, creds: TokenProvider, authority?: SourceAuthority) {
    this.#api = new Api(cfg);
    this.instance = `mediawiki:${cfg.site}`;
    this.#creds = creds;
    this.#authority = authority;
    this.#pageSize = Math.min(cfg.pageSize ?? 25, 500);
  }

  capabilities(): Capabilities {
    // Deletes are not listed by allpages: a deleted page is hidden by reconcile, never tombstoned from a listing.
    return { version: 'mediawiki-action-api/1', history: true, deletes: false, delegatedAuth: true, formats: ['wikitext'], limits: { pageSize: this.#pageSize, maxBytes: MAX_BYTES } };
  }

  /**
   * One allpages listing (redirects excluded) with each page's head revision. The cursor is
   * `<ns>|<continue params>`: only allpages continuation keys, validated when returned and again on use.
   */
  async #list(scope: string, cursor?: string): Promise<{ pages: MwPage[]; next?: string }> {
    if (scope !== this.instance) throw new PublicError('SCOPE', 'Unknown MediaWiki scope');
    const order = this.#api.cfg.namespaces;
    const c = cursor ?? `${order[0]}|`;
    const sep = c.indexOf('|');
    const ns = Number(c.slice(0, sep));
    const cont = new URLSearchParams(c.slice(sep + 1));
    if (!/^\d+$/.test(c.slice(0, sep)) || !this.#api.ns.has(ns) || [...cont.keys()].some((k) => !LIST_CONTINUE.has(k))) throw new SourceError('malformed');
    const body = await this.#api.get({
      generator: 'allpages', gapnamespace: ns, gapfilterredir: 'nonredirects', gaplimit: this.#pageSize, prop: 'revisions', rvprop: 'ids|timestamp', ...Object.fromEntries(cont),
    }, this.#creds);
    const pages = body.query?.pages ?? []; // an empty listing has no query at all
    for (const p of pages) {
      if (!Number.isInteger(p?.pageid) || p.ns !== ns || !Number.isInteger(p.revisions?.[0]?.revid)) throw new SourceError('malformed');
    }
    let next: string | undefined;
    if (body.continue) {
      const returned = Object.entries(body.continue);
      if (returned.some(([k, v]) => !LIST_CONTINUE.has(k) || typeof v !== 'string')) throw new SourceError('malformed');
      next = `${ns}|${new URLSearchParams(returned as [string, string][])}`;
    } else if (order.indexOf(ns) + 1 < order.length) next = `${order[order.indexOf(ns) + 1]}|`;
    return { pages: pages.filter((p) => !p.redirect && !p.missing), next };
  }

  #ref(p: MwPage, v: MwRevision = p.revisions![0]): ItemRef {
    return { instance: this.instance, nativeId: String(p.pageid), kind: 'page', parent: `ns:${p.ns}`, revision: String(v.revid), authoredAt: iso(v.timestamp) };
  }

  async discover(scope: string, cursor?: string): Promise<Page<ItemRef>> {
    const l = await this.#list(scope, cursor);
    const entries = l.pages.map((p) => this.#ref(p));
    return { entries, next: l.next, watermark: cursor ? undefined : entries.map((e) => e.authoredAt).sort().at(-1), completeness: 'complete' };
  }

  // shortcut: changes scans the allpages listing (as Confluence v2 does); use list=recentchanges when a wiki is large enough that a full listing per poll hurts.
  async changes(scope: string, since?: string, cursor?: string): Promise<Page<Change>> {
    const sep = cursor ? cursor.indexOf('|') : -1;
    const s = cursor ? cursor.slice(0, sep) || undefined : since;
    const l = await this.#list(scope, cursor?.slice(sep + 1));
    const out: Change[] = [];
    let complete = true;
    for (const p of l.pages) {
      // A move adds a revision, so a moved page is seen here under its new title and namespace, same page ID.
      if (s && Date.parse(this.#ref(p).authoredAt) < Date.parse(s)) continue;
      const v = await this.#revisionsSince(p, s);
      complete &&= v.complete;
      for (const ref of v.refs) out.push({ op: 'upsert', at: ref.authoredAt, ref });
    }
    out.sort(byKey((c) => `${c.at}|${c.ref.nativeId.padStart(20, '0')}|${c.ref.revision.padStart(20, '0')}`));
    return { entries: out, next: l.next && `${s ?? ''}|${l.next}`, watermark: out.map((c) => c.at).sort().at(-1) ?? s, completeness: complete ? 'complete' : 'partial' };
  }

  /** Every readable revision at or after `since`, newest first from the API, always including the head. Hidden revisions are skipped. */
  async #revisionsSince(p: MwPage, since?: string): Promise<{ refs: ItemRef[]; complete: boolean }> {
    const refs = new Map<number, ItemRef>([[p.revisions![0].revid, this.#ref(p)]]);
    if (!since) return { refs: [...refs.values()], complete: true };
    let cont: unknown = '';
    for (let n = 0; typeof cont === 'string'; n++) {
      if (n === MAX_HISTORY_PAGES) return { refs: [...refs.values()], complete: false };
      const body = await this.#api.get({ prop: 'revisions', pageids: p.pageid, rvprop: 'ids|timestamp', rvlimit: this.#pageSize, rvend: since, ...(cont ? { rvcontinue: cont } : {}) }, this.#creds);
      const q = body.query?.pages?.[0];
      if (q?.pageid !== p.pageid || !Array.isArray(q.revisions)) throw new SourceError('malformed');
      for (const v of q.revisions) {
        if (!Number.isInteger(v?.revid)) throw new SourceError('malformed');
        if (!hidden(v) && Date.parse(iso(v.timestamp)) >= Date.parse(since)) refs.set(v.revid, this.#ref(p, v));
      }
      cont = body.continue?.rvcontinue;
    }
    return { refs: [...refs.values()], complete: true };
  }

  async reconcile(scope: string, cursor?: string): Promise<Page<Access>> {
    const l = await this.#list(scope, cursor);
    return { entries: l.pages.map((p) => ({ ref: this.#ref(p), accessState: 'ok' as const })), next: l.next, completeness: 'complete' };
  }

  async read(ref: ItemRef): Promise<Buffer | null> {
    if (ref.instance !== this.instance || !ID.test(ref.nativeId) || !ID.test(ref.revision)) throw new SourceError('forbidden');
    const body = await this.#api.get({ prop: 'revisions', revids: ref.revision, rvprop: 'ids|timestamp|content', rvslots: 'main' }, this.#creds);
    if (body.query?.badrevids) throw new SourceError('not-found');
    const p = body.query?.pages?.[0];
    const v = p?.revisions?.[0];
    if (String(p?.pageid) !== ref.nativeId || String(v?.revid) !== ref.revision) throw new SourceError('malformed');
    // Moved since it was listed: hide now; the next sync sees the new namespace and decides afresh.
    if (`ns:${p!.ns}` !== ref.parent || !this.#api.ns.has(p!.ns)) throw new SourceError('forbidden');
    if (hidden(v!)) throw new SourceError('forbidden');
    const main = v!.slots?.main;
    if (typeof main?.content !== 'string') throw new SourceError('malformed');
    if (main.contentmodel !== 'wikitext') throw new SourceError('unsupported'); // CSS, JavaScript, JSON, Lua pages
    const bytes = Buffer.from(wikitextToText(main.content, String(p!.title ?? '')).text);
    return bytes.length > MAX_BYTES ? null : bytes;
  }

  authorize(principal: Principal, ref: SourceRef, purpose: Purpose): Decision { return this.#authority?.check(principal, ref, purpose) ?? 'unknown'; }
}

/**
 * Query-time authority from delegated reads as the end user, like ConfluenceAuthority: `verify` reads
 * each revision as the user and `check` answers only from those reads within a short TTL; anything
 * unverified, failed or expired is `unknown`. Every revision is checked on its own, never inferred from
 * the current page: deleted or suppressed text, or a revision the user cannot read, is denied even when
 * the page is public. Wiki extensions that change page visibility are unsupported until tested.
 */
export class MediaWikiAuthority implements SourceAuthority {
  readonly instance: string;
  readonly #api: Api;
  readonly #o: AuthorityOptions;
  readonly #decisions = new Map<string, Map<string, { decision: Decision; at: number }>>();
  #epoch = 1;
  constructor(cfg: MediaWikiConfig, o: AuthorityOptions) {
    this.#api = new Api(cfg);
    this.instance = `mediawiki:${cfg.site}`;
    this.#o = o;
  }
  get epoch() { return this.#epoch; }

  /** Delegated reads for one request; replaces this principal's earlier decisions. */
  async verify(principal: Principal, refs: SourceRef[]): Promise<void> {
    this.#epoch++;
    const now = this.#o.now ?? Date.now;
    const table = new Map<string, { decision: Decision; at: number }>();
    this.#decisions.set(who(principal), table);
    const creds = await this.#o.userCredentials(principal).catch(() => null);
    for (const ref of refs) {
      if (ref.instance !== this.instance || table.has(what(ref))) continue;
      table.set(what(ref), { decision: creds ? await this.#read(ref, creds) : 'unknown', at: now() });
    }
  }

  async #read(ref: SourceRef, creds: TokenProvider): Promise<Decision> {
    if (!ID.test(ref.nativeId) || !ID.test(ref.revision)) return 'deny';
    try {
      const body = await this.#api.get({ prop: 'revisions', revids: ref.revision, rvprop: 'ids|content', rvslots: 'main' }, creds);
      const p = body.query?.pages?.[0];
      const v = p?.revisions?.[0];
      // Evidence stored under one namespace is never served under another: a moved page needs a fresh sync.
      return !body.query?.badrevids && String(p?.pageid) === ref.nativeId && String(v?.revid) === ref.revision && `ns:${p!.ns}` === ref.scope
        && this.#api.ns.has(p!.ns) && !hidden(v!) && typeof v!.slots?.main?.content === 'string' ? 'allow' : 'deny';
    } catch (e) {
      return e instanceof SourceError && (e.errorClass === 'forbidden' || e.errorClass === 'not-found') ? 'deny' : 'unknown';
    }
  }

  check(principal: Principal, ref: SourceRef, purpose: Purpose): Decision {
    if (ref.instance !== this.instance) return 'unknown';
    if (!this.#o.purposes.includes(purpose)) return 'deny';
    const d = this.#decisions.get(who(principal))?.get(what(ref));
    return d && (this.#o.now ?? Date.now)() - d.at <= (this.#o.ttlMs ?? 30_000) ? d.decision : 'unknown';
  }
}
