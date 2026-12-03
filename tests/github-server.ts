// Local replay of recorded synthetic GitHub responses (fixtures/github/recorded.json) on
// 127.0.0.1 with an ephemeral port. Tests override single routes to inject 429s, 403s, removals
// and truncation. It never forwards anything anywhere.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { GithubApi, GithubConnector, type GithubRepo } from '../src/connectors/github.ts';

export interface Reply { status: number; body?: unknown; headers?: Record<string, string>; hang?: boolean }
export const recorded = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'github', 'recorded.json'), 'utf8')) as
  { commits: { A: string; B: string }; responses: Record<string, Reply> };
export const { A, B } = recorded.commits;
export const R = '/repos/x-test/shop';
export const TOKEN = 'ghs_synthetic_test_token_x';

export async function replayServer() {
  const once = new Map<string, Reply[]>(); // consumed one per request, then the recorded reply
  const fixed = new Map<string, Reply>(); // replaces the recorded reply until cleared
  const requests: { method: string; path: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    requests.push({ method: req.method!, path: req.url!, auth: req.headers.authorization });
    const r = once.get(key)?.shift() ?? fixed.get(key) ?? recorded.responses[key] ?? { status: 404, body: { message: 'Not Found' } };
    if (r.hang) return; // never answers: the client's timeout must fire
    res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers });
    res.end(r.body === undefined ? '' : JSON.stringify(r.body));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base, requests,
    once(key: string, ...replies: Reply[]) { once.set(key, [...(once.get(key) ?? []), ...replies]); },
    set(key: string, reply: Reply) { fixed.set(key, reply); },
    clear(key: string) { fixed.delete(key); },
    close: () => { server.closeAllConnections(); return new Promise<void>((ok) => server.close(() => ok())); },
  };
}
export type Replay = Awaited<ReturnType<typeof replayServer>>;

export const fakeTokens = () => {
  const calls: boolean[] = [];
  return { calls, token: async (refresh = false) => { calls.push(refresh); return TOKEN; } };
};
export const shop = (pin?: string): GithubRepo => ({ owner: 'x-test', name: 'shop', id: 1001, ...(pin ? { pin } : {}) });
export const api = (srv: Replay, o: { timeoutMs?: number; now?: () => number } = {}) =>
  new GithubApi({ baseUrl: srv.base, tokens: fakeTokens(), timeoutMs: o.timeoutMs ?? 2000, now: o.now });
export const connector = (srv: Replay, pin?: string, o: { pageSize?: number; timeoutMs?: number; now?: () => number } = {}) =>
  new GithubConnector({ instance: 'gh-x', repos: [shop(pin)], api: api(srv, o), pageSize: o.pageSize ?? 3 });
