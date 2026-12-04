// Recorded-response server for the MediaWiki connector tests (feature 010 US2, #24). Serves synthetic
// Action API JSON (formatversion 2: generator=allpages listings, prop=revisions by page or revision
// ID with rvslots=main, continuation, badrevids, texthidden and suppressed flags, errors as status 200)
// built from fixtures/mediawiki/, on 127.0.0.1 at an ephemeral port. It plays the source: tests edit,
// move, delete and revision-delete, inject faults and read its request log. Never a real wiki.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fixturePath } from '../src/ingest.ts';
import type { LogEntry, ServerFault } from './confluence-server.ts';

export interface MRevision { revid: number; timestamp: string; text: string; hidden?: 'text' | 'suppressed' }
export interface MPage { pageid: number; ns: number; title: string; redirect?: boolean; deleted?: boolean; revisions: MRevision[] }

export const CRAWLER = 'synthetic-crawler-token';

export async function startMediaWiki() {
  const site = JSON.parse(readFileSync(join(fixturePath('mediawiki'), 'site.json'), 'utf8'));
  const accounts: Record<string, { read: boolean }> = site.accounts;
  const pages: MPage[] = structuredClone(site.pages);
  let nextId = 9000;
  const log: LogEntry[] = [];
  const faults: ServerFault[] = [];
  const hooks: { rewriteContinue?: (c: Record<string, string>) => Record<string, string> } = {};

  const server = createServer((req, res) => handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://${site.site}:${port}/w/api.php`;

  const live = () => pages.filter((p) => !p.deleted);
  const head = (p: MPage) => p.revisions.at(-1)!;
  const byId = (id: number) => live().find((p) => p.pageid === id);
  const revJson = (r: MRevision, content: boolean) => ({
    revid: r.revid, parentid: 0, timestamp: r.timestamp, ...(r.hidden === 'suppressed' && { suppressed: true }),
    ...(content ? { slots: { main: { contentmodel: 'wikitext', contentformat: 'text/x-wiki', ...(r.hidden ? { texthidden: true } : { content: r.text }) } } }
      : r.hidden ? { texthidden: true } : {}),
  });
  const pageJson = (p: MPage, revisions: MRevision[], content: boolean) =>
    ({ pageid: p.pageid, ns: p.ns, title: p.title, ...(p.redirect && { redirect: true }), revisions: revisions.map((r) => revJson(r, content)) });

  function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url!, base);
    const q = url.searchParams;
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    log.push({ method: req.method!, host: String(req.headers.host), url: url.pathname + url.search, token });
    if (req.method !== 'GET') return send(405, { error: { code: 'mustbeposted' } });
    const f = faults.find((x) => x.path.test(url.pathname + url.search) && (x.times ?? Infinity) > 0);
    if (f) {
      if (f.times !== undefined) f.times--;
      if (f.hang) return;
      return send(f.status, f.body ?? { error: { code: 'internal_api_error' } }, f.headers);
    }
    if (url.pathname !== '/w/api.php' || q.get('action') !== 'query' || q.get('format') !== 'json' || q.get('formatversion') !== '2') return send(404, {});
    const acct = accounts[token];
    if (!acct) return send(200, { error: { code: 'mwoauth-invalid-authorization' } });
    if (!acct.read) return send(200, { error: { code: 'readapidenied' } });
    const limit = Number(q.get('gaplimit') ?? q.get('rvlimit') ?? 10);

    if (q.get('generator') === 'allpages') {
      const ns = Number(q.get('gapnamespace') ?? 0);
      const from = q.get('gapcontinue') ?? '';
      const all = live().filter((p) => p.ns === ns && !(q.get('gapfilterredir') === 'nonredirects' && p.redirect))
        .sort((a, b) => (a.title < b.title ? -1 : 1)).filter((p) => p.title >= from);
      const out: Record<string, unknown> = all.length ? { query: { pages: all.slice(0, limit).map((p) => pageJson(p, [head(p)], false)) } } : { batchcomplete: true };
      if (all.length > limit) {
        const c = { gapcontinue: all[limit].title, continue: 'gapcontinue||' };
        out.continue = hooks.rewriteContinue ? hooks.rewriteContinue(c) : c;
      }
      return send(200, out);
    }
    if (q.has('revids')) {
      const id = Number(q.get('revids'));
      const p = live().find((x) => x.revisions.some((r) => r.revid === id));
      if (!p) return send(200, { query: { badrevids: { [id]: { revid: id, missing: true } } } });
      return send(200, { query: { pages: [pageJson(p, [p.revisions.find((r) => r.revid === id)!], q.get('rvprop')!.includes('content'))] } });
    }
    if (q.has('pageids')) {
      const p = byId(Number(q.get('pageids')));
      if (!p) return send(200, { query: { pages: [{ pageid: Number(q.get('pageids')), missing: true }] } });
      const end = q.get('rvend');
      const revs = [...p.revisions].reverse().filter((r) => !end || Date.parse(r.timestamp) >= Date.parse(end));
      const start = q.has('rvcontinue') ? revs.findIndex((r) => String(r.revid) === q.get('rvcontinue')) : 0;
      const out: Record<string, unknown> = { query: { pages: [pageJson(p, revs.slice(start, start + limit), false)] } };
      if (start + limit < revs.length) out.continue = { rvcontinue: String(revs[start + limit].revid), continue: '||' };
      return send(200, out);
    }
    return send(200, { error: { code: 'badvalue' } });
  }

  return {
    base, port, pages, log, faults, hooks,
    page: (id: number) => pages.find((p) => p.pageid === id)!,
    edit(id: number, text: string, timestamp: string) { byId(id)!.revisions.push({ revid: nextId++, timestamp, text }); },
    /** A move adds a null revision to the page (same ID) and leaves a redirect page with a new ID at the old title. */
    move(id: number, title: string, timestamp: string, ns?: number) {
      const p = byId(id)!;
      pages.push({ pageid: nextId++, ns: p.ns, title: p.title, redirect: true, revisions: [{ revid: nextId++, timestamp, text: `#REDIRECT [[${title}]]\n` }] });
      Object.assign(p, { title, ns: ns ?? p.ns });
      p.revisions.push({ revid: nextId++, timestamp, text: head(p).text });
    },
    hide(revid: number, how: 'text' | 'suppressed') { pages.flatMap((p) => p.revisions).find((r) => r.revid === revid)!.hidden = how; },
    remove(id: number) { byId(id)!.deleted = true; },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
export type MediaWikiServer = Awaited<ReturnType<typeof startMediaWiki>>;
