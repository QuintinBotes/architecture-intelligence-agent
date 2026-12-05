// Fixture connector: the synthetic Git repository and wiki export as a source with a change feed
// and an injectable fault plan. Content is read through the existing inert readers. Scopes are
// source instances (`git-a`, `wiki-a`).
import { join } from 'node:path';
import type { FixtureAuthority, SourceRef } from '../authz.ts';
import { loadJson, type Scenario } from '../ingest.ts';
import type { Decision, Principal, Purpose } from '../model.ts';
import { buildFixtureRepo, commitInfo, listTree, readBlob } from '../sources/git.ts';
import { readWikiExport } from '../sources/wiki-export.ts';
import { byKey } from '../util.ts';
import { SourceError, type Access, type Capabilities, type Change, type Connector, type ItemRef, type Page } from './port.ts';

export const MAX_BYTES = 1024 * 1024;

export interface Fault {
  on: 'discover' | 'read' | 'changes' | 'reconcile';
  kind: '429' | 'timeout' | '403' | 'malformed' | 'oversize' | 'truncated' | 'expired';
  nativeId?: string; // read: only this item; truncated: the item left out of the page
  times?: number; // default: every matching call
  retryAfterMs?: number;
}
interface Entry { change: Change; body?: () => Buffer | null }
const bodyKey = (r: ItemRef) => `${r.instance}|${r.nativeId}@${r.revision}`;

export class FixtureConnector implements Connector {
  readonly calls: { op: string; nativeId?: string; since?: string; cursor?: string }[] = [];
  readonly partial = new Set<string>(); // scopes whose enumeration is known to be incomplete
  readonly #feed = new Map<string, Entry[]>();
  readonly #bodies = new Map<string, () => Buffer | null>();
  readonly #pageSize: number;
  readonly #authority?: FixtureAuthority;
  faults: Fault[];
  constructor(opts: { pageSize?: number; faults?: Fault[]; authority?: FixtureAuthority } = {}) {
    this.#pageSize = opts.pageSize ?? 2;
    this.faults = opts.faults ?? [];
    this.#authority = opts.authority;
  }

  /** The scopes this source has a feed for. */
  get scopes(): string[] { return [...this.#feed.keys()]; }

  /** Append a change to a scope's feed; the loader and tests are the source's only writers. */
  add(scope: string, change: Change, body?: () => Buffer | null) {
    if (!this.#feed.has(scope)) this.#feed.set(scope, []);
    this.#feed.get(scope)!.push({ change, body });
    if (body) this.#bodies.set(bodyKey(change.ref), body);
  }

  /** Git commits A, B (as upserts/deletes of changed paths) and every wiki page version, in source time. */
  static fromFixture(fixtureDir: string, workDir: string, opts: ConstructorParameters<typeof FixtureConnector>[0] = {}): FixtureConnector {
    const fx = new FixtureConnector(opts);
    const { instance, repo: name } = loadJson<Scenario>(join(fixtureDir, 'scenario.json')).baseline;
    const repo = join(workDir, name);
    const { A, B } = buildFixtureRepo(fixtureDir, repo);
    let prev = new Map<string, string>();
    for (const commit of [A, B]) {
      const at = commitInfo(repo, commit).authoredAt;
      const ref = (path: string): ItemRef => ({ instance, nativeId: `${name}:${path}`, kind: 'file', parent: `repo:${name}`, revision: commit, authoredAt: at });
      const tree = listTree(repo, commit);
      for (const e of tree) if (prev.get(e.path) !== e.blob) fx.add(instance, { op: 'upsert', at, ref: ref(e.path) }, () => readBlob(repo, e.blob, e.size));
      for (const p of prev.keys()) if (!tree.some((e) => e.path === p)) fx.add(instance, { op: 'delete', at, ref: ref(p) });
      prev = new Map(tree.map((e) => [e.path, e.blob]));
    }
    const w = readWikiExport(join(fixtureDir, 'wiki'));
    if (!w.complete) fx.partial.add(w.instance);
    for (const v of w.versions) {
      const ref: ItemRef = { instance: w.instance, nativeId: v.pageId, kind: 'page', parent: v.parent, revision: String(v.version), authoredAt: v.authoredAt };
      fx.add(w.instance, { op: 'upsert', at: v.authoredAt, ref }, () => v.bytes);
    }
    return fx;
  }

  capabilities(): Capabilities {
    return { version: 'fixture1', history: true, deletes: true, delegatedAuth: false, formats: ['text/markdown', 'text/plain'], limits: { pageSize: this.#pageSize, maxBytes: MAX_BYTES } };
  }

  async discover(scope: string, cursor?: string): Promise<Page<ItemRef>> {
    const f = await this.#call('discover', undefined, cursor);
    const page = this.#page(scope, this.#heads(scope).filter((h) => !h.denied).map((h) => h.ref), cursor, '', f);
    return { ...page, watermark: this.#sorted(scope).at(-1)?.change.at };
  }

  async read(ref: ItemRef): Promise<Buffer | null> {
    const f = await this.#call('read', ref.nativeId);
    if (this.#heads(ref.instance).find((h) => h.ref.nativeId === ref.nativeId)?.denied) throw new SourceError('forbidden');
    if (f?.kind === 'malformed') return Buffer.from([0xc3, 0x28]); // invalid UTF-8
    if (f?.kind === 'oversize') return Buffer.alloc(MAX_BYTES + 1, 0x61);
    const body = this.#bodies.get(bodyKey(ref));
    if (!body) throw new SourceError('not-found');
    return body();
  }

  async authorize(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision> { return this.#authority?.check(principal, ref, purpose) ?? 'unknown'; }

  async changes(scope: string, since?: string, cursor?: string): Promise<Page<Change>> {
    const f = await this.#call('changes', undefined, cursor, since);
    const s = cursor ? cursor.slice(cursor.indexOf('|') + 1) : since ?? '';
    const feed = this.#sorted(scope).filter((e) => !s || Date.parse(e.change.at) >= Date.parse(s)).map((e) => e.change);
    const page = this.#page(scope, feed, cursor, s, f);
    return { ...page, completeness: 'complete', watermark: page.entries.at(-1)?.at ?? (s || undefined) };
  }

  async reconcile(scope: string, cursor?: string): Promise<Page<Access>> {
    const f = await this.#call('reconcile', undefined, cursor);
    return this.#page(scope, this.#heads(scope).map((h) => ({ ref: h.ref, accessState: h.denied ? 'denied' as const : 'ok' as const })), cursor, '', f);
  }

  /** Feed in source order with a stable tie-break by source ID and revision. */
  #sorted(scope: string) { return [...(this.#feed.get(scope) ?? [])].sort(byKey((e) => `${new Date(e.change.at).toISOString()}|${e.change.ref.nativeId}|${e.change.ref.revision}`)); }

  /** Current head per item after folding the feed; a revoked item stays listed as denied. */
  #heads(scope: string): { ref: ItemRef; denied: boolean }[] {
    const heads = new Map<string, { ref: ItemRef; denied: boolean }>();
    for (const { change: ch } of this.#sorted(scope)) {
      const id = ch.ref.nativeId;
      if (ch.from && ch.from.nativeId !== id) heads.delete(ch.from.nativeId);
      if (ch.op === 'delete') heads.delete(id);
      else if (ch.op === 'revoke') heads.set(id, { ref: heads.get(id)?.ref ?? ch.ref, denied: true });
      else if (!heads.has(id) || heads.get(id)!.ref.authoredAt <= ch.ref.authoredAt || heads.get(id)!.denied) heads.set(id, { ref: ch.ref, denied: false });
    }
    return [...heads.values()].sort(byKey((h) => h.ref.nativeId));
  }

  #page<T>(scope: string, all: T[], cursor: string | undefined, since: string, f: Fault | undefined): Page<T> {
    const start = cursor ? Number(cursor.slice(0, cursor.indexOf('|'))) : 0;
    const end = start + this.#pageSize;
    let entries = all.slice(start, end);
    const truncated = f?.kind === 'truncated' || this.partial.has(scope);
    if (f?.kind === 'truncated') entries = entries.filter((e) => ((e as { ref?: ItemRef }).ref ?? (e as ItemRef)).nativeId !== f.nativeId);
    return { entries, next: end < all.length ? `${end}|${since}` : undefined, completeness: truncated ? 'partial' : 'complete' };
  }

  /** Apply the fault plan to one call: throws for 429/403/expired, hangs for timeout, returns data faults. */
  async #call(op: Fault['on'], nativeId?: string, cursor?: string, since?: string): Promise<Fault | undefined> {
    this.calls.push({ op, nativeId, cursor, since });
    const f = this.faults.find((x) => x.on === op && (!x.nativeId || x.nativeId === nativeId || x.kind === 'truncated') && (x.times ?? Infinity) > 0
      && (x.kind !== 'expired' || cursor));
    if (!f) return undefined;
    if (f.times !== undefined) f.times--;
    if (f.kind === '429') throw new SourceError('rate-limited', f.retryAfterMs);
    if (f.kind === '403') throw new SourceError('forbidden');
    if (f.kind === 'expired') throw new SourceError('expired');
    if (f.kind === 'timeout') await new Promise(() => {}); // never answers; the worker's call deadline fires
    return f;
  }
}
