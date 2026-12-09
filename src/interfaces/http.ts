// Local HTTP adapter (feature 015): `POST /v1/<operation>`, JSON in and out, bearer token passed to
// the service, which verifies it. Bound to loopback by `runHttp`. No CORS headers and JSON only, so a
// browser page cannot call it cross-origin (the preflight fails). Errors are one generic shape.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { rejectToken } from '../policy/token.ts';
import { isOperation, type Service } from '../service.ts';
import { PublicError, stableStringify } from '../util.ts';

export interface HttpLimits { maxBodyBytes: number; timeoutMs: number }
export const LIMITS: HttpLimits = { maxBodyBytes: 64 * 1024, timeoutMs: 10_000 };

const STATUS: Record<string, number> = {
  BAD_REQUEST: 400, UNAUTHENTICATED: 401, POLICY_BLOCK: 403, NOT_FOUND: 404, TOO_LARGE: 413, UNSUPPORTED_MEDIA_TYPE: 415, UNAVAILABLE: 503, LEDGER_MISSING: 503, TIMEOUT: 503,
  SCOPE_MISMATCH: 409, AMBIGUOUS_MAPPING: 409, PARTIAL: 409, // the evidence cannot answer the comparison as asked
};

function readBody(req: IncomingMessage, max: number): Promise<string> {
  const tooLarge = () => new PublicError('TOO_LARGE', 'The request body is too large.');
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) return reject(tooLarge());
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { req.removeAllListeners('data').resume(); reject(tooLarge()); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function httpServer(service: Service, limits: HttpLimits = LIMITS): Server {
  // Backstops for slow clients; the race below bounds the work itself.
  return createServer({ requestTimeout: limits.timeoutMs, headersTimeout: limits.timeoutMs }, async (req, res) => {
    const send = (status: number, body: unknown, extra: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
      res.end(stableStringify(body));
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      const op = /^\/v1\/(\w+)$/.exec(req.url ?? '')?.[1] ?? '';
      if (req.method !== 'POST' || !isOperation(op)) throw new PublicError('NOT_FOUND', 'No such operation.');
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!token) throw rejectToken('missing');
      if (!/^application\/json(;|$)/i.test(req.headers['content-type'] ?? '')) throw new PublicError('UNSUPPORTED_MEDIA_TYPE', 'Send a JSON body (application/json).');
      const body = await readBody(req, limits.maxBodyBytes);
      let input: unknown;
      try { input = JSON.parse(body); } catch { throw new PublicError('BAD_REQUEST', 'The request is not valid: the body is not JSON.'); }
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PublicError('TIMEOUT', 'The request took too long; retry later.')), limits.timeoutMs); });
      send(200, await Promise.race([service[op](token, input as never), late]));
    } catch (e) {
      const err = e instanceof PublicError ? e : new PublicError('INTERNAL', 'The request failed.');
      const extra: Record<string, string> = err.code === 'TIMEOUT' || err.code === 'UNAVAILABLE' ? { 'retry-after': '1' } : {};
      if (err.code === 'TOO_LARGE') extra.connection = 'close';
      send(STATUS[err.code] ?? 500, { error: { code: err.code, message: err.message } }, extra);
    } finally { clearTimeout(timer); }
  });
}

/** `archintel serve`: listen on loopback until SIGINT or SIGTERM. */
export async function runHttp(service: Service, port: number, log: (line: string) => void): Promise<void> {
  const server = httpServer(service);
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const { address, port: bound } = server.address() as { address: string; port: number };
  log(`listening on http://${address}:${bound}`);
  await new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
import type { WriteStats as _VerifyAlert } from '../ledger/port.ts'; // deliberate L-1 violation: verification PR, never merged
