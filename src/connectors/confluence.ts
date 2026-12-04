// Confluence Cloud connector (feature 008, docs/ingestion-spec.md): read-only over REST v2, one
// allowlisted site and allowlisted space IDs. Built and tested against synthetic responses in v2
// shape (tests/confluence-server.ts); live use is blocked on a read-only grant and approvals (#8).
// Identity: instance `confluence:<site>` + page ID; revision = page version; scope = `space:<id>`.
import type { LookupFunction } from 'node:net';
import type { SourceAuthority, SourceRef } from '../authz.ts';
import { storageToText } from '../extract/storage.ts';
import type { Decision, Principal, Purpose } from '../model.ts';
import { byKey, PublicError } from '../util.ts';
import { httpGet, protocolAllowed, retryAfterMs } from './http.ts';
import { SourceError, type Access, type Capabilities, type Change, type Connector, type ItemRef, type Page } from './port.ts';

export const MAX_BYTES = 1024 * 1024;
const API = '/wiki/api/v2';
const MAX_VERSION_PAGES = 20; // per page per sync; beyond it the sync is reported partial

/** Supplies an Authorization header value. Tokens never enter evidence, logs or errors. */
export interface TokenProvider { authorization(): Promise<string> }
export const oauthToken = (token: () => Promise<string>): TokenProvider => ({ authorization: async () => `Bearer ${await token()}` });
export const apiToken = (account: string, token: () => Promise<string>): TokenProvider =>
  ({ authorization: async () => `Basic ${Buffer.from(`${account}:${await token()}`).toString('base64')}` });

export interface ConfluenceConfig {
  site: string; // e.g. acme.x.test; with the page ID it is the item identity
  baseUrl?: string; // default https://<site>; the OAuth gateway form is https://<gateway>/ex/confluence/<cloudId>
  spaces: string[]; // allowlisted space IDs, in sync order
  pageSize?: number; timeoutMs?: number;
  lookup?: LookupFunction; // tests only: resolve .test names to the local server
}

interface V2Version { number: number; createdAt: string }
interface V2Page { id: string; status: string; title?: string; spaceId: string; version: V2Version; body?: { storage?: { value?: unknown; representation?: string } } }
interface V2List<T> { results: T[]; _links?: { next?: string } }

const ID = /^\d{1,20}$/;
const iso = (t: string) => { const ms = Date.parse(t); if (Number.isNaN(ms)) throw new SourceError('malformed'); return new Date(ms).toISOString(); };

/** HTTP status → error class. 403 is never retried (the worker hides); 3xx is never followed. */
function statusError(status: number, headers: Parameters<typeof retryAfterMs>[0]): SourceError {
  if (status === 429 || (status === 503 && headers['retry-after'])) return new SourceError('rate-limited', retryAfterMs(headers));
  if (status === 401 || status === 403) return new SourceError('forbidden');
  if (status === 404 || status === 410) return new SourceError('not-found');
  if (status >= 500) return new SourceError('timeout'); // transient: retried within the worker's bounds
  return new SourceError('malformed');
}

/** The site's GET-only API client: every URL, ours or returned, is resolved under the base and checked. */
class Client {
  readonly cfg: ConfluenceConfig;
  readonly base: URL;
  readonly prefix: string;
  readonly spaces: Set<string>;
  constructor(cfg: ConfluenceConfig) {
    this.cfg = cfg;
    this.base = new URL(cfg.baseUrl ?? `https://${cfg.site}`);
    this.prefix = this.base.pathname.replace(/\/$/, '');
    this.spaces = new Set(cfg.spaces);
    if (!protocolAllowed(this.base) || !cfg.spaces.length || !cfg.spaces.every((s) => ID.test(s))) {
      throw new PublicError('CONFIG', 'Confluence needs an https base URL and at least one allowlisted space ID');
    }
  }

  /** Resolve a link; refused unless it stays on the base origin and `allowed` accepts its path under the v2 API. */
  link(href: string, allowed: (apiPath: string) => boolean): URL {
    // Gateway sites return links without their /ex/confluence/<cloudId> prefix.
    const rel = href.startsWith('/') && !href.startsWith('//') && !href.startsWith(`${this.prefix}/wiki/`) ? this.prefix + href : href;
    let u: URL;
    try { u = new URL(rel, this.base); } catch { throw new SourceError('malformed'); }
    const path = u.pathname.startsWith(this.prefix + API + '/') ? u.pathname.slice(this.prefix.length + API.length) : '';
    if (u.origin !== this.base.origin || u.username || u.password || !path || !allowed(path)) throw new SourceError('malformed');
    return u;
  }

  async get(u: URL, auth: TokenProvider): Promise<unknown> {
    let authorization: string;
    try { authorization = await auth.authorization(); } catch { throw new SourceError('forbidden'); }
    const r = await httpGet(u, {
      allowedHosts: [this.base.hostname], headers: { authorization, accept: 'application/json' },
      timeoutMs: this.cfg.timeoutMs ?? 30_000, maxBytes: 4 * MAX_BYTES, lookup: this.cfg.lookup,
    });
    if (r.status !== 200) throw statusError(r.status, r.headers);
    try { return JSON.parse(r.body.toString('utf8')); } catch { throw new SourceError('malformed'); }
  }
}

const listingPath = (space: string) => `/spaces/${space}/pages`;
const QUERY = {
  discover: 'status=current&sort=-modified-date',
  changes: 'status=current,trashed&sort=modified-date', // v2 has no modified-since filter
  reconcile: 'status=current&sort=id',
} as const;

export class ConfluenceConnector implements Connector {
  readonly instance: string;
  readonly #c: Client;
  readonly #creds: TokenProvider;
  readonly #authority?: SourceAuthority;
  readonly #pageSize: number;
  constructor(cfg: ConfluenceConfig, creds: TokenProvider, authority?: SourceAuthority) {
    this.#c = new Client(cfg);
    this.instance = `confluence:${cfg.site}`;
    this.#creds = creds;
    this.#authority = authority;
    this.#pageSize = Math.min(cfg.pageSize ?? 25, 250);
  }

  capabilities(): Capabilities {
    return { version: 'confluence-cloud-v2/1', history: true, deletes: true, delegatedAuth: true, formats: ['storage'], limits: { pageSize: this.#pageSize, maxBytes: MAX_BYTES } };
  }

  #first(space: string, q: keyof typeof QUERY) { return `${API}${listingPath(space)}?limit=${this.#pageSize}&${QUERY[q]}`; }

  /** One listing page. The next cursor is the returned next link (validated now and again on use) or the next space's first listing. */
  async #list(scope: string, cursor: string | undefined, q: keyof typeof QUERY): Promise<{ results: V2Page[]; next?: string }> {
    if (scope !== this.instance) throw new PublicError('SCOPE', 'Unknown Confluence scope');
    const spaces = this.#c.cfg.spaces;
    let space = '';
    const u = this.#c.link(cursor ?? this.#first(spaces[0], q), (p) => spaces.some((s) => p === listingPath(s) && (space = s)));
    const body = await this.#c.get(u, this.#creds) as V2List<V2Page>;
    if (!Array.isArray(body?.results)) throw new SourceError('malformed');
    for (const p of body.results) {
      if (!ID.test(String(p?.id)) || p.spaceId !== space || !Number.isInteger(p.version?.number)) throw new SourceError('malformed');
    }
    const returned = body._links?.next;
    let next: string | undefined;
    if (returned) { const n = this.#c.link(returned, (p) => p === listingPath(space)); next = n.pathname.slice(this.#c.prefix.length) + n.search; }
    else if (spaces.indexOf(space) + 1 < spaces.length) next = this.#first(spaces[spaces.indexOf(space) + 1], q);
    return { results: body.results, next };
  }

  #ref(p: V2Page, v: V2Version = p.version): ItemRef {
    return { instance: this.instance, nativeId: p.id, kind: 'page', parent: `space:${p.spaceId}`, revision: String(v.number), authoredAt: iso(v.createdAt) };
  }

  async discover(scope: string, cursor?: string): Promise<Page<ItemRef>> {
    const l = await this.#list(scope, cursor, 'discover');
    const entries = l.results.filter((p) => p.status === 'current').map((p) => this.#ref(p));
    // The first page of a backfill pins the watermark at the newest version it saw.
    return { entries, next: l.next, watermark: cursor ? undefined : entries.map((e) => e.authoredAt).sort().at(-1), completeness: 'complete' };
  }

  async changes(scope: string, since?: string, cursor?: string): Promise<Page<Change>> {
    const sep = cursor ? cursor.indexOf('|') : -1;
    const s = cursor ? cursor.slice(0, sep) || undefined : since;
    const l = await this.#list(scope, cursor?.slice(sep + 1), 'changes');
    const out: Change[] = [];
    let complete = true;
    for (const p of l.results) {
      const head = this.#ref(p);
      // A trashed page is an authoritative delete; a page that just vanished is left to reconcile.
      if (p.status === 'trashed') { out.push({ op: 'delete', at: head.authoredAt, ref: head }); continue; }
      if (p.status !== 'current' || (s && Date.parse(head.authoredAt) < Date.parse(s))) continue;
      const v = await this.#versionsSince(p, s);
      complete &&= v.complete;
      for (const ref of v.refs) out.push({ op: 'upsert', at: ref.authoredAt, ref });
    }
    out.sort(byKey((c) => `${c.at}|${c.ref.nativeId}|${c.ref.revision.padStart(10, '0')}`));
    const latest = out.filter((c) => c.op === 'upsert').map((c) => c.at).sort().at(-1);
    return { entries: out, next: l.next && `${s ?? ''}|${l.next}`, watermark: latest ?? s, completeness: complete ? 'complete' : 'partial' };
  }

  /** Every version created at or after `since` (history where retrievable), always including the head. */
  async #versionsSince(p: V2Page, since?: string): Promise<{ refs: ItemRef[]; complete: boolean }> {
    const head = this.#ref(p);
    if (!since) return { refs: [head], complete: true };
    const refs = new Map<number, ItemRef>([[p.version.number, head]]);
    let href: string | undefined = `${API}/pages/${p.id}/versions?limit=${this.#pageSize}`;
    for (let n = 0; href; n++) {
      if (n === MAX_VERSION_PAGES) return { refs: [...refs.values()], complete: false };
      const body = await this.#c.get(this.#c.link(href, (x) => x === `/pages/${p.id}/versions`), this.#creds) as V2List<V2Version>;
      if (!Array.isArray(body?.results)) throw new SourceError('malformed');
      for (const v of body.results) {
        if (!Number.isInteger(v?.number)) throw new SourceError('malformed');
        if (Date.parse(iso(v.createdAt)) >= Date.parse(since)) refs.set(v.number, this.#ref(p, v));
      }
      href = body._links?.next;
    }
    return { refs: [...refs.values()], complete: true };
  }

  async reconcile(scope: string, cursor?: string): Promise<Page<Access>> {
    const l = await this.#list(scope, cursor, 'reconcile');
    return { entries: l.results.filter((p) => p.status === 'current').map((p) => ({ ref: this.#ref(p), accessState: 'ok' as const })), next: l.next, completeness: 'complete' };
  }

  async read(ref: ItemRef): Promise<Buffer | null> {
    if (ref.instance !== this.instance || !ID.test(ref.nativeId) || !ID.test(ref.revision)) throw new SourceError('forbidden');
    const u = this.#c.link(`${API}/pages/${ref.nativeId}?body-format=storage&version=${ref.revision}`, (p) => p === `/pages/${ref.nativeId}`);
    const p = await this.#c.get(u, this.#creds) as V2Page;
    if (p?.id !== ref.nativeId || p.version?.number !== Number(ref.revision)) throw new SourceError('malformed');
    if (['trashed', 'deleted', 'draft'].includes(p.status)) throw new SourceError('not-found');
    // Moved since it was listed: hide now; the next sync sees the new space and decides afresh.
    if (`space:${p.spaceId}` !== ref.parent || !this.#c.spaces.has(p.spaceId)) throw new SourceError('forbidden');
    const s = p.body?.storage;
    if (s?.representation !== 'storage' || typeof s.value !== 'string') throw new SourceError('malformed');
    const bytes = Buffer.from(storageToText(s.value, String(p.title ?? '')).text);
    return bytes.length > MAX_BYTES ? null : bytes;
  }

  async authorize(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision> { return this.#authority?.check(principal, ref, purpose) ?? 'unknown'; }
}

export interface AuthorityOptions {
  purposes: Purpose[]; // organizational policy: uses allowed even when the source allows the read
  userCredentials: (p: Principal) => Promise<TokenProvider | null>; // the end user's own delegated token
  ttlMs?: number; now?: () => number;
}

/**
 * Query-time authority from delegated reads as the end user: Confluence itself applies space
 * permissions and page and inherited ancestor restrictions to the read. `check` answers from a
 * decision younger than the TTL, else reads as the user; `verify` reads a request's refs again up
 * front and bumps the epoch. A failed read or missing user token is `unknown` (fail closed).
 */
export class ConfluenceAuthority implements SourceAuthority {
  readonly instance: string;
  readonly #c: Client;
  readonly #o: AuthorityOptions;
  // The promise is cached so concurrent checks on one ref share a single read.
  readonly #decisions = new Map<string, Map<string, { decision: Promise<Decision>; at: number }>>();
  #epoch = 1;
  constructor(cfg: ConfluenceConfig, o: AuthorityOptions) {
    this.#c = new Client(cfg);
    this.instance = `confluence:${cfg.site}`;
    this.#o = o;
  }
  get epoch() { return this.#epoch; }

  /** Delegated reads for one request; replaces this principal's earlier decisions. */
  async verify(principal: Principal, refs: SourceRef[]): Promise<void> {
    this.#epoch++;
    const table = new Map<string, { decision: Promise<Decision>; at: number }>();
    this.#decisions.set(who(principal), table);
    for (const ref of refs) if (ref.instance === this.instance && !table.has(what(ref))) await this.#load(principal, ref);
  }

  /** One delegated read; a changed answer for a ref bumps the epoch, as `verify` does. */
  #load(principal: Principal, ref: SourceRef): Promise<Decision> {
    let table = this.#decisions.get(who(principal));
    if (!table) this.#decisions.set(who(principal), table = new Map());
    const prev = table.get(what(ref))?.decision;
    const decision = this.#o.userCredentials(principal).catch(() => null)
      .then((creds) => (creds ? this.#read(ref, creds) : 'unknown' as const))
      .then(async (d) => { if (prev && d !== await prev) this.#epoch++; return d; });
    table.set(what(ref), { decision, at: (this.#o.now ?? Date.now)() });
    return decision;
  }

  async #read(ref: SourceRef, creds: TokenProvider): Promise<Decision> {
    if (!ID.test(ref.nativeId) || !ID.test(ref.revision)) return 'deny';
    try {
      const u = this.#c.link(`${API}/pages/${ref.nativeId}${ref.isCurrent ? '' : `?version=${ref.revision}`}`, (p) => p === `/pages/${ref.nativeId}`);
      const p = await this.#c.get(u, creds) as V2Page;
      // Evidence stored under one space is never served under another: a moved page needs a fresh sync.
      return p?.id === ref.nativeId && `space:${p.spaceId}` === ref.scope && this.#c.spaces.has(p.spaceId) ? 'allow' : 'deny';
    } catch (e) {
      return e instanceof SourceError && (e.errorClass === 'forbidden' || e.errorClass === 'not-found') ? 'deny' : 'unknown';
    }
  }

  async check(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision> {
    if (ref.instance !== this.instance) return 'unknown';
    if (!this.#o.purposes.includes(purpose)) return 'deny';
    const d = this.#decisions.get(who(principal))?.get(what(ref));
    return d && (this.#o.now ?? Date.now)() - d.at <= (this.#o.ttlMs ?? 30_000) ? d.decision : this.#load(principal, ref);
  }
}
const who = (p: Principal) => JSON.stringify([p.tenant, p.issuer, p.subject]);
const what = (r: SourceRef) => JSON.stringify([r.instance, r.scope, r.nativeId, r.revision, r.isCurrent]);
