// Read-only HTTP for live connectors: GET and HEAD only, an explicit host allowlist, a timeout on
// every call, and redirects followed only to allowlisted hosts. TLS is required off loopback.
// Bodies and headers are never logged; the log holds method, path and status (the source operation log).
import { SourceError } from './port.ts';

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
