// GitHub connector (feature 007): selected repositories, read-only, at pinned commits, through the
// Git data and commits REST APIs. Item = repository ID + path; revision = commit (+ the blob SHA,
// verified on every read). Built against recorded synthetic responses; live use is blocked on the
// read-only GitHub App grant, source-owner approval and the M3 IAM gate (specs/007-github-connector).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceAuthority, SourceRef } from '../authz.ts';
import type { Decision, Principal, Purpose } from '../model.ts';
import { git } from '../sources/git.ts';
import { byKey } from '../util.ts';
import { ReadOnlyHttp } from './http.ts';
import { SourceError, type Access, type Capabilities, type Change, type Connector, type ItemRef, type Page } from './port.ts';

export const MAX_BYTES = 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/;
const LFS = Buffer.from('version https://git-lfs.github.com/spec/v1');
// shortcut: generated files are recognized by header markers only; read linguist-generated in .gitattributes if they slip through.
const GENERATED = /@generated\b|^\W*Code generated .* DO NOT EDIT\.?$/m;
const MAX_TREE_CALLS = 1000; // per repository listing; beyond it the listing is partial
const MAX_COMMIT_PAGES = 10; // 100 commits a page
const MAX_COMMIT_FILES = 300; // GitHub lists at most this many files per commit page
const READ_PERMISSIONS = new Set(['read', 'triage', 'write', 'maintain', 'admin']);

/** Supplies GitHub App installation tokens. Minting one is a POST to GitHub, so it lives outside this read-only client. */
export interface InstallationTokenProvider { token(refresh?: boolean): Promise<string> }
/** One selected repository. `id` is GitHub's immutable repository ID; `pin` a commit SHA (else the default branch head, resolved once per run). */
export interface GithubRepo { owner: string; name: string; id: number; pin?: string }
export type ExclusionReason = 'submodule' | 'symlink' | 'binary' | 'lfs' | 'generated' | 'oversize' | 'private-fork';
interface TreeEntry { path: string; mode: string; type: string; sha: string; size?: number }
interface Listing { refs: ItemRef[]; watermark?: string; partial: boolean }

/** GitHub REST over the read-only client: auth header, API version, status → SourceError classes. */
export class GithubApi {
  readonly http: ReadOnlyHttp;
  readonly #base: string;
  readonly #tokens: InstallationTokenProvider;
  readonly #now: () => number;
  constructor(o: { tokens: InstallationTokenProvider; baseUrl?: string; allowedHosts?: string[]; timeoutMs?: number; now?: () => number }) {
    this.#base = (o.baseUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.http = new ReadOnlyHttp({ allowedHosts: o.allowedHosts ?? [new URL(this.#base).host], timeoutMs: o.timeoutMs });
    this.#tokens = o.tokens;
    this.#now = o.now ?? Date.now;
  }

  async get<T = any>(path: string): Promise<T> {
    for (let refresh = false; ; refresh = true) {
      const res = await this.http.request('GET', this.#base + path, {
        authorization: `Bearer ${await this.#tokens.token(refresh)}`, accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', 'user-agent': 'archintel-readonly',
      });
      if (res.status === 401 && !refresh) continue; // expired installation token: mint once more, same scope
      if (res.status !== 200) throw this.#failure(res.status, res.headers, res.body);
      try { return JSON.parse(res.body.toString()) as T; } catch { throw new SourceError('malformed'); }
    }
  }

  /** 429 and secondary limits are transient with a Retry-After floor; any other 401/403 is final (never retried with broader scope). */
  #failure(status: number, h: Headers, body: Buffer): SourceError {
    const after = h.get('retry-after');
    const reset = h.get('x-ratelimit-remaining') === '0' ? h.get('x-ratelimit-reset') : null;
    const waitMs = after ? Number(after) * 1000 : reset ? Math.max(0, Number(reset) * 1000 - this.#now()) : undefined;
    if (status === 429 || (status === 403 && (waitMs !== undefined || /secondary rate limit/i.test(body.toString())))) {
      return new SourceError('rate-limited', Number.isFinite(waitMs) ? waitMs : 60_000);
    }
    if (status === 401 || status === 403) return new SourceError('forbidden');
    if (status === 404 || status === 410) return new SourceError('not-found');
    if (status === 408 || status >= 500) return new SourceError('timeout');
    return new SourceError('malformed');
  }
}

const repoPath = (r: GithubRepo) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;
const iso = (d: string) => new Date(d).toISOString();
const gitBlobSha = (b: Buffer) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
/** Paths come from the source: no absolute, empty, dot or .git segments before they become IDs or files. */
const safePath = (p: string) => typeof p === 'string' && p.length > 0 && !p.includes('\0')
  && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git');

export class GithubConnector implements Connector {
  readonly #instance: string;
  readonly #repos: GithubRepo[];
  readonly #api: GithubApi;
  readonly #pageSize: number;
  readonly #authority?: SourceAuthority;
  readonly #excluded = new Map<string, { nativeId: string; revision: string; reason: ExclusionReason }>();
  readonly #memo = new Map<string, Promise<unknown>>();
  constructor(o: { instance: string; repos: GithubRepo[]; api: GithubApi; pageSize?: number; authority?: SourceAuthority }) {
    for (const r of o.repos) if (!Number.isSafeInteger(r.id) || (r.pin !== undefined && !SHA.test(r.pin))) throw new Error(`invalid repository selection ${r.owner}/${r.name}`);
    if (new Set(o.repos.map((r) => r.id)).size !== o.repos.length) throw new Error('duplicate repository selection');
    this.#instance = o.instance;
    this.#repos = o.repos;
    this.#api = o.api;
    this.#pageSize = o.pageSize ?? 100;
    this.#authority = o.authority;
  }

  /** Inputs left out by the support matrix, per item and revision (docs/support-matrix-github.md). */
  get excluded() { return [...this.#excluded.values()].sort(byKey((e) => `${e.nativeId}@${e.revision}`)); }

  capabilities(): Capabilities {
    return { version: 'github1', history: true, deletes: true, delegatedAuth: true, formats: ['text/*'], limits: { pageSize: this.#pageSize, maxBytes: MAX_BYTES } };
  }

  async discover(scope: string, cursor?: string): Promise<Page<ItemRef>> {
    const { offset, targets } = await this.#cursor(scope, cursor);
    return this.#slice(await this.#listing(targets, false), offset, targets, (l) => l.refs);
  }

  async reconcile(scope: string, cursor?: string): Promise<Page<Access>> {
    const { offset, targets } = await this.#cursor(scope, cursor, true);
    // A repository removed from the installation lists nothing, so its items are missing from a complete scan.
    return this.#slice(await this.#listing(targets, true), offset, targets, (l) => l.refs.map((ref) => ({ ref, accessState: 'ok' as const })));
  }

  async changes(scope: string, since?: string, cursor?: string): Promise<Page<Change>> {
    const { offset, targets, since: s } = await this.#cursor(scope, cursor, false, since ?? '');
    const h = await this.#memoize(`changes|${targets.join(',')}|${s}`, () => this.#history(targets, s));
    const end = offset + this.#pageSize;
    const entries = h.changes.slice(offset, end);
    return {
      entries, next: end < h.changes.length ? `${end}|${targets.join(',')}|${s}` : undefined,
      watermark: entries.at(-1)?.at ?? (s || undefined), completeness: h.partial ? 'partial' : 'complete',
    };
  }

  async read(ref: ItemRef): Promise<Buffer | null> {
    const r = this.#repoOf(ref);
    const path = ref.nativeId.slice(ref.nativeId.indexOf(':') + 1);
    if (!SHA.test(ref.revision) || !safePath(path)) throw new SourceError('malformed');
    const e = await this.#entry(r, ref.revision, path);
    if (!e) throw new SourceError('not-found');
    const exclude = (reason: ExclusionReason) => { this.#exclude(ref.nativeId, ref.revision, reason); return new SourceError('unsupported'); };
    if (e.type === 'commit') throw exclude('submodule');
    if (e.mode === '120000') throw exclude('symlink');
    if (e.type !== 'blob') throw new SourceError('not-found');
    if ((e.size ?? 0) > MAX_BYTES) { this.#exclude(ref.nativeId, ref.revision, 'oversize'); return null; }
    const blob = await this.#api.get<{ content: string; encoding: string }>(`${repoPath(r)}/git/blobs/${e.sha}`);
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string') throw new SourceError('malformed');
    const bytes = Buffer.from(blob.content, 'base64');
    if (bytes.length > MAX_BYTES) { this.#exclude(ref.nativeId, ref.revision, 'oversize'); return null; }
    if (gitBlobSha(bytes) !== e.sha) throw new SourceError('malformed'); // bytes are exactly the pinned blob
    if (bytes.subarray(0, LFS.length).equals(LFS)) throw exclude('lfs');
    if (bytes.subarray(0, 8000).includes(0)) throw exclude('binary');
    if (GENERATED.test(bytes.subarray(0, 1024).toString())) throw exclude('generated');
    return bytes;
  }

  async authorize(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision> { return this.#authority?.check(principal, ref, purpose) ?? 'unknown'; }

  // ---- internals ----

  #exclude(nativeId: string, revision: string, reason: ExclusionReason) { this.#excluded.set(`${nativeId}@${revision}`, { nativeId, revision, reason }); }

  #memoize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (!this.#memo.has(key)) this.#memo.set(key, fn().catch((e) => { this.#memo.delete(key); throw e; }));
    return this.#memo.get(key) as Promise<T>;
  }

  /** Only allowlisted repositories, and only under this instance and the item's own repository scope. */
  #repoOf(ref: ItemRef): GithubRepo {
    const id = ref.nativeId.slice(0, ref.nativeId.indexOf(':'));
    const r = this.#repos.find((x) => String(x.id) === id);
    if (ref.instance !== this.#instance || !r || ref.parent !== `repo:${id}`) throw new SourceError('forbidden');
    return r;
  }

  /** A cursor carries its own query: offset, the commit pinned per repository ('-' = removed) and `since`. */
  async #cursor(scope: string, cursor: string | undefined, tolerateRemoved = false, since = '') {
    if (scope !== this.#instance) throw new SourceError('not-found');
    if (!cursor) return { offset: 0, targets: await Promise.all(this.#repos.map((r) => this.#target(r, tolerateRemoved))), since };
    const [o, t, s = ''] = cursor.split('|');
    const targets = t.split(',');
    if (!/^\d+$/.test(o) || targets.length !== this.#repos.length || targets.some((x) => x !== '-' && !SHA.test(x))) throw new SourceError('expired');
    return { offset: Number(o), targets, since: s };
  }

  #slice<T>(l: Listing, offset: number, targets: string[], map: (l: Listing) => T[]): Page<T> {
    const all = map(l);
    const end = offset + this.#pageSize;
    return { entries: all.slice(offset, end), next: end < all.length ? `${end}|${targets.join(',')}` : undefined, watermark: l.watermark, completeness: l.partial ? 'partial' : 'complete' };
  }

  /** 'ok', or why the repository is not read: gone from the installation (404 or another repository at that name) or a private fork. */
  #state(r: GithubRepo): Promise<'ok' | 'removed' | 'private-fork'> {
    return this.#memoize(`repo|${r.id}`, async () => {
      let meta: { id: number; fork?: boolean; private?: boolean };
      try { meta = await this.#api.get(repoPath(r)); } catch (e) {
        if (e instanceof SourceError && e.errorClass === 'not-found') return 'removed';
        throw e;
      }
      if (meta.id !== r.id) return 'removed';
      return meta.fork && meta.private ? 'private-fork' : 'ok';
    });
  }

  #target(r: GithubRepo, tolerateRemoved: boolean): Promise<string> {
    return this.#memoize(`target|${r.id}|${tolerateRemoved}`, async () => {
      const state = await this.#state(r);
      if (state === 'removed') { if (tolerateRemoved) return '-'; throw new SourceError('not-found'); }
      if (r.pin) return r.pin;
      const meta = await this.#api.get<{ default_branch: string }>(repoPath(r));
      const head = await this.#api.get<{ sha: string }>(`${repoPath(r)}/commits/${encodeURIComponent(meta.default_branch)}`);
      if (!SHA.test(head.sha)) throw new SourceError('malformed');
      return head.sha;
    });
  }

  #commit(r: GithubRepo, sha: string) {
    return this.#memoize(`commit|${r.id}|${sha}`, async () => {
      const c = await this.#api.get<{ sha: string; tree: { sha: string }; committer: { date: string } }>(`${repoPath(r)}/git/commits/${sha}`);
      if (c.sha !== sha) throw new SourceError('malformed');
      return { tree: c.tree.sha, at: iso(c.committer.date) };
    });
  }

  #tree(r: GithubRepo, sha: string, recursive: boolean) {
    return this.#memoize(`tree|${r.id}|${sha}|${recursive}`, () =>
      this.#api.get<{ tree: TreeEntry[]; truncated: boolean }>(`${repoPath(r)}/git/trees/${sha}${recursive ? '?recursive=1' : ''}`));
  }

  /** Every entry under a tree. A truncated recursive answer is never taken as complete: walk the subtrees, or report partial. */
  async #walk(r: GithubRepo, sha: string, prefix: string, out: TreeEntry[], budget: { calls: number }): Promise<boolean> {
    if (--budget.calls < 0) return true;
    const rec = await this.#tree(r, sha, true);
    if (!rec.truncated) { for (const e of rec.tree) if (e.type !== 'tree') out.push({ ...e, path: prefix + e.path }); return false; }
    if (--budget.calls < 0) return true;
    const flat = await this.#tree(r, sha, false);
    let partial = flat.truncated;
    for (const e of flat.tree) {
      if (e.type === 'tree') partial = (await this.#walk(r, e.sha, `${prefix}${e.path}/`, out, budget)) || partial;
      else out.push({ ...e, path: prefix + e.path });
    }
    return partial;
  }

  /** All supported files of every selected repository at its pinned commit, by native ID. */
  #listing(targets: string[], tolerateRemoved: boolean): Promise<Listing> {
    return this.#memoize(`list|${targets.join(',')}|${tolerateRemoved}`, async () => {
      const refs: ItemRef[] = [];
      let partial = false, watermark: string | undefined;
      for (const [i, r] of this.#repos.entries()) {
        const state = await this.#state(r);
        if (state === 'removed' || targets[i] === '-') { if (tolerateRemoved) continue; throw new SourceError('not-found'); }
        if (state === 'private-fork') { this.#exclude(`${r.id}:`, targets[i], 'private-fork'); continue; }
        const c = await this.#commit(r, targets[i]);
        if (!watermark || c.at > watermark) watermark = c.at;
        const entries: TreeEntry[] = [];
        partial = (await this.#walk(r, c.tree, '', entries, { calls: MAX_TREE_CALLS })) || partial;
        for (const e of entries) {
          const nativeId = `${r.id}:${e.path}`;
          if (!safePath(e.path)) { partial = true; continue; }
          this.#memo.set(`entry|${r.id}|${targets[i]}|${e.path}`, Promise.resolve(e));
          if (e.type === 'commit') this.#exclude(nativeId, targets[i], 'submodule');
          else if (e.mode === '120000') this.#exclude(nativeId, targets[i], 'symlink');
          else if (e.type === 'blob') refs.push({ instance: this.#instance, nativeId, kind: 'file', parent: `repo:${r.id}`, revision: targets[i], authoredAt: c.at });
        }
      }
      return { refs: refs.sort(byKey((x) => x.nativeId)), watermark, partial };
    });
  }

  /** One path's tree entry at a commit: from the listing, else by walking path segments (no recursive fetch). */
  #entry(r: GithubRepo, commit: string, path: string): Promise<TreeEntry | null> {
    return this.#memoize(`entry|${r.id}|${commit}|${path}`, async () => {
      let tree = (await this.#commit(r, commit)).tree;
      const parts = path.split('/');
      for (const [i, name] of parts.entries()) {
        const e = (await this.#tree(r, tree, false)).tree.find((x) => x.path === name);
        if (!e) return null;
        if (i === parts.length - 1) return { ...e, path };
        if (e.type !== 'tree') return null;
        tree = e.sha;
      }
      return null;
    });
  }

  /**
   * Changes per commit reachable from the pinned commit since `since`, oldest first: each changed
   * path becomes a revision at the commit that changed it. Merge commits and capped file lists
   * make the page partial so a reconcile recovers what a per-commit diff may miss.
   */
  async #history(targets: string[], since: string): Promise<{ changes: Change[]; partial: boolean }> {
    const changes: Change[] = [];
    let partial = false;
    for (const [i, r] of this.#repos.entries()) {
      const state = await this.#state(r);
      if (state === 'removed') throw new SourceError('not-found'); // a reconcile hides what it served
      if (state !== 'ok') continue;
      const listed: { sha: string }[] = [];
      for (let page = 1; ; page++) {
        if (page > MAX_COMMIT_PAGES) { partial = true; break; }
        const q = new URLSearchParams({ sha: targets[i], ...(since ? { since } : {}), per_page: '100', page: String(page) });
        const batch = await this.#api.get<{ sha: string }[]>(`${repoPath(r)}/commits?${q}`);
        listed.push(...batch);
        if (batch.length < 100) break;
      }
      for (const { sha } of listed.reverse()) {
        if (!SHA.test(sha)) throw new SourceError('malformed');
        const c = await this.#api.get<{ commit: { committer: { date: string } }; parents: { sha: string }[]; files?: { filename: string; status: string; previous_filename?: string }[] }>(`${repoPath(r)}/commits/${sha}`);
        const at = iso(c.commit.committer.date);
        const files = c.files ?? [];
        if (c.parents.length > 1 || files.length >= MAX_COMMIT_FILES) partial = true;
        const ref = (path: string): ItemRef => ({ instance: this.#instance, nativeId: `${r.id}:${path}`, kind: 'file', parent: `repo:${r.id}`, revision: sha, authoredAt: at });
        for (const f of files) {
          if (!safePath(f.filename) || (f.previous_filename !== undefined && !safePath(f.previous_filename))) { partial = true; continue; }
          if (f.status === 'removed') changes.push({ op: 'delete', at, ref: ref(f.filename) });
          else if (f.status === 'renamed' && f.previous_filename) {
            // The old path is absent at this commit (a delete); the new path links to it for review.
            changes.push({ op: 'rename', at, ref: ref(f.filename), from: ref(f.previous_filename) }, { op: 'delete', at, ref: ref(f.previous_filename) });
          } else if (f.status !== 'unchanged') changes.push({ op: 'upsert', at, ref: ref(f.filename) });
        }
      }
    }
    return { changes: changes.sort(byKey((c) => `${c.at}|${c.ref.nativeId}|${c.ref.revision}`)), partial };
  }
}

/**
 * Delegated repository access (FR-004): GitHub answers, per caller and repository, through
 * `GET /repos/{owner}/{repo}/collaborators/{username}/permission` with the installation token.
 * `check` answers from a decision younger than `maxAgeMs`, else asks GitHub; `refresh` asks again
 * for every selected repository. Unselected repositories, failures and timeouts are 'unknown' (fail closed).
 */
export class GithubAuthority implements SourceAuthority {
  readonly #o: { instance: string; repos: GithubRepo[]; api: GithubApi; users: GithubUser[]; maxAgeMs: number; now: () => number };
  // The promise is cached so concurrent checks on one repository share a single request.
  readonly #decisions = new Map<string, { decision: Promise<Decision>; at: number }>();
  #epoch = 1;
  constructor(o: { instance: string; repos: GithubRepo[]; api: GithubApi; users: GithubUser[]; maxAgeMs?: number; now?: () => number }) {
    this.#o = { ...o, maxAgeMs: o.maxAgeMs ?? 30_000, now: o.now ?? Date.now };
  }
  get epoch() { return this.#epoch; }

  /** Ask GitHub for this principal's access to every selected repository; a changed answer bumps the epoch. */
  async refresh(principal: Principal): Promise<void> {
    await Promise.all(this.#o.repos.map((r) => this.#load(principal, r)));
  }

  async check(principal: Principal, ref: SourceRef, _purpose: Purpose): Promise<Decision> {
    const r = this.#o.repos.find((x) => String(x.id) === ref.scope);
    if (ref.instance !== this.#o.instance || !r) return 'unknown';
    const d = this.#decisions.get(`${principal.issuer}|${principal.subject}|${r.id}`);
    return d && this.#o.now() - d.at <= this.#o.maxAgeMs ? d.decision : this.#load(principal, r);
  }

  #load(principal: Principal, r: GithubRepo): Promise<Decision> {
    const key = `${principal.issuer}|${principal.subject}|${r.id}`;
    const prev = this.#decisions.get(key)?.decision;
    const decision = this.#ask(principal, r).then(async (d) => { if (d !== await prev) this.#epoch++; return d; });
    this.#decisions.set(key, { decision, at: this.#o.now() });
    return decision;
  }

  async #ask(principal: Principal, r: GithubRepo): Promise<Decision> {
    // Identity joins on issuer + immutable subject to GitHub's immutable user ID; the login is only the URL key.
    const user = this.#o.users.find((u) => u.issuer === principal.issuer && u.subject === principal.subject);
    if (!user) return 'deny';
    try {
      const meta = await this.#o.api.get<{ id: number }>(repoPath(r));
      if (meta.id !== r.id) return 'unknown'; // another repository now holds this name
      const p = await this.#o.api.get<{ permission: string; user?: { id: number } }>(`${repoPath(r)}/collaborators/${encodeURIComponent(user.login)}/permission`);
      if (p.user?.id !== user.id) return 'unknown'; // the login now names someone else
      return READ_PERMISSIONS.has(p.permission) ? 'allow' : p.permission === 'none' ? 'deny' : 'unknown';
    } catch { return 'unknown'; }
  }
}
export interface GithubUser { issuer: string; subject: string; login: string; id: number }

/**
 * Put one repository's supported files at its pinned commit into a local Git object store and
 * commit them, so Proofmesh (execution disabled) indexes exactly the fetched bytes. Plumbing only:
 * nothing is checked out. Returns the local commit; blob SHAs equal GitHub's.
 */
export async function materialize(gh: GithubConnector, scope: string, repoId: number, dest: string): Promise<{ commit: string; upstream: string; files: number }> {
  const refs: ItemRef[] = [];
  for (let cursor: string | undefined, first = true; first || cursor; first = false) {
    const page = await gh.discover(scope, cursor);
    refs.push(...page.entries.filter((r) => r.parent === `repo:${repoId}`));
    cursor = page.next;
  }
  if (!refs.length) throw new SourceError('not-found');
  mkdirSync(dest, { recursive: true });
  git(dest, ['init', '-q', '-b', 'main']);
  const tmp = mkdtempSync(join(tmpdir(), 'archintel-gh-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    const files: { path: string; file: string }[] = [];
    for (const [i, ref] of refs.entries()) {
      let bytes: Buffer | null;
      try { bytes = await gh.read(ref); } catch (e) { if (e instanceof SourceError && e.errorClass === 'unsupported') continue; throw e; }
      if (!bytes) continue; // oversize: listed by the connector, not indexed
      const file = join(tmp, `b${i}`);
      writeFileSync(file, bytes);
      files.push({ path: ref.nativeId.slice(ref.nativeId.indexOf(':') + 1), file });
    }
    // shortcut: one git call per 500 files and mode 100644 for all (exec bits ignored); batch via stdin if repositories grow large.
    for (let i = 0; i < files.length; i += 500) {
      const chunk = files.slice(i, i + 500);
      const shas = git(dest, ['hash-object', '-w', '--no-filters', '--', ...chunk.map((f) => f.file)]).toString().trim().split('\n');
      git(dest, ['update-index', '--add', ...chunk.flatMap((f, j) => ['--cacheinfo', `100644,${shas[j]},${f.path}`])], env);
    }
    const tree = git(dest, ['write-tree'], env).toString().trim();
    const at = refs[0].authoredAt;
    const id = { GIT_AUTHOR_NAME: 'archintel', GIT_AUTHOR_EMAIL: 'archintel@x.test', GIT_COMMITTER_NAME: 'archintel', GIT_COMMITTER_EMAIL: 'archintel@x.test', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    const commit = git(dest, ['commit-tree', tree, '-m', `github ${repoId}@${refs[0].revision}`], id).toString().trim();
    git(dest, ['update-ref', 'refs/heads/main', commit]);
    return { commit, upstream: refs[0].revision, files: files.length };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
