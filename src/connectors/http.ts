// GET-only HTTP client for read-only connectors. GET is the only verb it can send; it refuses
// hosts off the allowlist, never follows redirects (3xx is returned as-is), bounds each call with
// a timeout and caps the response size. Status mapping is the caller's: sources differ.
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { SourceError } from './port.ts';

export interface GetOptions {
  allowedHosts: string[]; headers: Record<string, string>; timeoutMs: number; maxBytes: number;
  lookup?: LookupFunction; // tests resolve reserved .test names to a local server
}
export interface GetResult { status: number; headers: IncomingHttpHeaders; body: Buffer }

/** Plain HTTP is allowed only for reserved `.test` hosts (local test servers). */
export const protocolAllowed = (u: URL) => u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname.endsWith('.test'));

export function httpGet(url: URL, o: GetOptions): Promise<GetResult> {
  if (!o.allowedHosts.includes(url.hostname) || !protocolAllowed(url) || url.username || url.password) return Promise.reject(new SourceError('malformed'));
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const fail = (c: 'timeout' | 'oversize') => { clearTimeout(deadline); req.destroy(); reject(new SourceError(c)); };
    const req = send(url, { method: 'GET', headers: o.headers, lookup: o.lookup, timeout: o.timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > o.maxBytes) fail('oversize'); else chunks.push(c); });
      res.on('end', () => { clearTimeout(deadline); resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }); });
      res.on('error', () => fail('timeout'));
    });
    // The socket timeout covers idle sockets; the deadline covers slow bodies.
    const deadline = setTimeout(() => fail('timeout'), o.timeoutMs);
    req.on('timeout', () => fail('timeout'));
    req.on('error', () => fail('timeout'));
    req.end();
  });
}

/** Retry-After in milliseconds (delta seconds or an HTTP date), or undefined. */
export function retryAfterMs(h: IncomingHttpHeaders, now = Date.now()): number | undefined {
  const v = h['retry-after'];
  if (typeof v !== 'string') return undefined;
  if (/^\d+$/.test(v.trim())) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, t - now);
}

// shortcut: two read-only clients (#7 GitHub follows allowlisted redirects; #8 Confluence never does); merge into one when a third connector lands.
// Read-only HTTP for live connectors: GET and HEAD only, an explicit host allowlist, a timeout on
// every call, and redirects followed only to allowlisted hosts. TLS is required off loopback.
// Bodies and headers are never logged; the log holds method, path and status (the source operation log).

export interface HttpResponse { status: number; headers: Headers; body: Buffer }
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MAX_REDIRECTS = 3;

export class ReadOnlyHttp {
  readonly log: { method: string; path: string; status: number }[] = [];
  readonly #hosts: string[];
  readonly #timeoutMs: number;
  constructor(o: { allowedHosts: string[]; timeoutMs?: number }) {
    this.#hosts = o.allowedHosts;
    this.#timeoutMs = o.timeoutMs ?? 30_000;
  }

  async request(method: 'GET' | 'HEAD', url: string, headers: Record<string, string> = {}): Promise<HttpResponse> {
    if (method !== 'GET' && method !== 'HEAD') throw new Error(`read-only client refuses ${String(method)}`);
    let u = new URL(url);
    for (let hop = 0; ; hop++) {
      if (!this.#hosts.includes(u.host) || (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname)))) {
        throw new SourceError('forbidden'); // off-allowlist host or plain HTTP off loopback: never sent
      }
      let res: Response, body: Buffer;
      try {
        res = await fetch(u, { method, headers, redirect: 'manual', signal: AbortSignal.timeout(this.#timeoutMs) });
        body = Buffer.from(await res.arrayBuffer());
      } catch {
        throw new SourceError('timeout'); // network failure or deadline: transient
      }
      this.log.push({ method, path: u.pathname + u.search, status: res.status });
      const loc = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !loc) return { status: res.status, headers: res.headers, body };
      if (hop >= MAX_REDIRECTS) throw new SourceError('malformed');
      u = new URL(loc, u);
    }
  }
}
