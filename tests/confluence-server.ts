// Recorded-response server for the Confluence connector tests (feature 008). Serves synthetic
// Confluence Cloud REST v2 JSON (page, page-version and space-page listings with opaque cursors)
// built from fixtures/confluence/, on 127.0.0.1 at an ephemeral port. It plays the source: tests
// edit, move, trash and restrict pages, inject faults, and read its request log. Never a real site.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { join } from 'node:path';
import { fixturePath } from '../src/ingest.ts';

export interface SVersion { number: number; createdAt: string; body: string }
export interface SPage { id: string; spaceId: string; parentId: string | null; title: string; status: 'current' | 'trashed' | 'archived'; restrictedTo: string[] | null; versions: SVersion[] }
interface Space { id: string; key: string; groups: string[] }
export interface ServerFault { path: RegExp; status: number; headers?: Record<string, string>; body?: unknown; times?: number; hang?: boolean }
export interface LogEntry { method: string; host: string; url: string; token: string }

export const CRAWLER = 'synthetic-crawler-token';

/** Every reserved `.x.test` name resolves to the local server, so a refused link is visible in the log if it were followed. */
export const lookup: LookupFunction = ((host: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => {
  if (!host.endsWith('.x.test')) return cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }));
  return opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
}) as unknown as LookupFunction;

export async function startConfluence() {
  const dir = fixturePath('confluence');
  const site = JSON.parse(readFileSync(join(dir, 'site.json'), 'utf8'));
  const spaces: Space[] = site.spaces;
  const accounts: Record<string, { accountId: string; groups: string[] }> = site.accounts;
  const pages: SPage[] = site.pages.map((p: SPage) => ({ ...p, versions: p.versions.map((v) => ({ ...v, body: readFileSync(join(dir, v.body), 'utf8') })) }));
  const log: LogEntry[] = [];
  const faults: ServerFault[] = [];
  const hooks: { rewriteNext?: (next: string) => string } = {};

  const server = createServer((req, res) => handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://${site.site}:${port}`;

  const headOf = (p: SPage) => p.versions.at(-1)!;
  const byId = (id: string | null) => pages.find((p) => p.id === id);
  const visible = (groups: string[], p: SPage) => {
    if (!spaces.find((s) => s.id === p.spaceId)!.groups.some((g) => groups.includes(g))) return false;
    for (let q: SPage | undefined = p, n = 0; q && n < 50; q = byId(q.parentId), n++) { // ancestors' restrictions are inherited
      if (q.restrictedTo && !q.restrictedTo.some((g) => groups.includes(g))) return false;
    }
    return true;
  };
  const pageJson = (p: SPage, v: SVersion, body: boolean) => ({
    id: p.id, status: p.status, title: p.title, spaceId: p.spaceId, parentId: p.parentId, parentType: p.parentId ? 'page' : null,
    authorId: 'acct-author', createdAt: p.versions[0].createdAt,
    version: { number: v.number, message: '', minorEdit: false, authorId: 'acct-author', createdAt: v.createdAt },
    ...(body ? { body: { storage: { representation: 'storage', value: v.body } } } : {}),
    _links: { webui: `/spaces/${spaces.find((s) => s.id === p.spaceId)!.key}/pages/${p.id}` },
  });
  const paginate = (items: unknown[], url: URL) => {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 25), 250);
    const c = url.searchParams.get('cursor');
    const start = c ? JSON.parse(Buffer.from(c, 'base64url').toString()).o : 0;
    const out: { results: unknown[]; _links: Record<string, string> } = { results: items.slice(start, start + limit), _links: { base: `${base}/wiki` } };
    if (start + limit < items.length) {
      const q = new URLSearchParams(url.searchParams);
      q.set('cursor', Buffer.from(JSON.stringify({ o: start + limit })).toString('base64url'));
      const next = `${url.pathname}?${q}`;
      out._links.next = hooks.rewriteNext ? hooks.rewriteNext(next) : next;
    }
    return out;
  };

  function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url!, base);
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    log.push({ method: req.method!, host: String(req.headers.host), url: url.pathname + url.search, token });
    if (req.method !== 'GET') return send(405, { message: 'read-only test source' });
    const f = faults.find((x) => x.path.test(url.pathname + url.search) && (x.times ?? Infinity) > 0);
    if (f) {
      if (f.times !== undefined) f.times--;
      if (f.hang) return; // never answers
      return send(f.status, f.body ?? { message: 'fault' }, f.headers);
    }
    const acct = accounts[token];
    if (!acct) return send(401, { message: 'Unauthorized' });
    let m: RegExpExecArray | null;
    if ((m = /^\/wiki\/api\/v2\/spaces\/(\d+)\/pages$/.exec(url.pathname))) {
      const space = spaces.find((s) => s.id === m![1]);
      if (!space || !space.groups.some((g) => acct.groups.includes(g))) return send(403, { message: 'Forbidden' });
      const statuses = url.searchParams.getAll('status').flatMap((s) => s.split(','));
      const sort = url.searchParams.get('sort') ?? 'id';
      const key = (p: SPage) => sort.endsWith('modified-date') ? `${headOf(p).createdAt}|${p.id.padStart(10, '0')}` : p.id.padStart(10, '0');
      const list = pages.filter((p) => p.spaceId === space.id && (statuses.length ? statuses : ['current']).includes(p.status) && visible(acct.groups, p))
        .sort((a, b) => (key(a) < key(b) ? -1 : 1) * (sort.startsWith('-') ? -1 : 1));
      return send(200, paginate(list.map((p) => pageJson(p, headOf(p), false)), url));
    }
    if ((m = /^\/wiki\/api\/v2\/pages\/(\d+)\/versions$/.exec(url.pathname))) {
      const p = byId(m[1]);
      if (!p || p.status !== 'current' || !visible(acct.groups, p)) return send(404, { message: 'Not found' });
      const vs = [...p.versions].reverse().map((v) => ({ number: v.number, message: '', minorEdit: false, authorId: 'acct-author', createdAt: v.createdAt }));
      return send(200, paginate(vs, url));
    }
    if ((m = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(url.pathname))) {
      const p = byId(m[1]);
      // Not visible and nonexistent answer alike.
      if (!p || p.status !== 'current' || !visible(acct.groups, p)) return send(404, { message: 'Not found' });
      const n = url.searchParams.get('version');
      const v = n ? p.versions.find((x) => x.number === Number(n)) : headOf(p);
      if (!v) return send(404, { message: 'Not found' });
      return send(200, pageJson(p, v, url.searchParams.get('body-format') === 'storage'));
    }
    return send(404, { message: 'Not found' });
  }

  return {
    base, port, pages, spaces, log, faults, hooks,
    page: (id: string) => byId(id)!,
    edit(id: string, body: string, createdAt: string) { const p = byId(id)!; p.versions.push({ number: headOf(p).number + 1, createdAt, body }); },
    move(id: string, spaceId: string) { byId(id)!.spaceId = spaceId; },
    trash(id: string) { byId(id)!.status = 'trashed'; },
    restrict(id: string, groups: string[] | null) { byId(id)!.restrictedTo = groups; },
    removeGroup(spaceId: string, group: string) { const s = spaces.find((x) => x.id === spaceId)!; s.groups = s.groups.filter((g) => g !== group); },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
export type ConfluenceServer = Awaited<ReturnType<typeof startConfluence>>;
