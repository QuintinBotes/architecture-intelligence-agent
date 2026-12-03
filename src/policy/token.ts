// Verify-only JWT (RFC 7519) with node:crypto. Only RS256 and ES256 are accepted, each only with a
// key of its own type, so `alg: none` and HMAC-keyed-with-a-public-key confusion cannot pass.
import { createPublicKey, verify, type webcrypto } from 'node:crypto';
import { PublicError } from '../util.ts';

export interface Jwks { keys: (webcrypto.JsonWebKey & { kid?: string; use?: string })[] }
export interface JwtClaims { iss: string; sub: string; aud: string | string[]; exp: number; nbf?: number; [claim: string]: unknown }

export const MAX_SKEW_SEC = 60;
const MAX_TOKEN_CHARS = 8192;
const ALGS: Record<string, { kty: string; crv?: string; dsaEncoding?: 'ieee-p1363' }> = {
  RS256: { kty: 'RSA' },
  ES256: { kty: 'EC', crv: 'P-256', dsaEncoding: 'ieee-p1363' },
};

/** Every rejection looks the same to the caller; `reason` is for tests and the internal audit. */
export const rejectToken = (reason: string) =>
  Object.assign(new PublicError('UNAUTHENTICATED', 'The request could not be authenticated.'), { reason });

/** Split and decode without trusting anything. Used to pick the issuer's key set before verifying. */
export function decodeJwt(token: string) {
  const parts = token.split('.');
  if (token.length > MAX_TOKEN_CHARS || parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) throw rejectToken('malformed');
  const json = (s: string): Record<string, unknown> => {
    let v: unknown;
    try { v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch { v = null; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw rejectToken('malformed');
    return v as Record<string, unknown>;
  };
  return { header: json(parts[0]), payload: json(parts[1]), signed: Buffer.from(`${parts[0]}.${parts[1]}`), signature: Buffer.from(parts[2], 'base64url') };
}

export function verifyJwt(token: string, jwks: Jwks, expect: { issuer: string; audience: string; now: number }): JwtClaims {
  const { header, payload: c, signed, signature } = decodeJwt(token);
  const alg = typeof header.alg === 'string' && Object.hasOwn(ALGS, header.alg) ? ALGS[header.alg] : null;
  if (!alg) throw rejectToken('alg');
  if ('crit' in header) throw rejectToken('crit'); // no extensions are understood, so none may be required
  const jwk = typeof header.kid === 'string' ? jwks.keys.find((k) => k.kid === header.kid) : undefined;
  if (!jwk) throw rejectToken('kid');
  if (jwk.kty !== alg.kty || jwk.crv !== alg.crv || (jwk.alg !== undefined && jwk.alg !== header.alg) || (jwk.use !== undefined && jwk.use !== 'sig')) throw rejectToken('alg');
  let ok = false;
  try { ok = verify('sha256', signed, { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: alg.dsaEncoding }, signature); } catch { ok = false; }
  if (!ok) throw rejectToken('signature');

  if (c.iss !== expect.issuer) throw rejectToken('iss');
  if (!(Array.isArray(c.aud) ? c.aud : [c.aud]).includes(expect.audience)) throw rejectToken('aud');
  if (typeof c.exp !== 'number' || expect.now >= c.exp + MAX_SKEW_SEC) throw rejectToken('exp');
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || expect.now < c.nbf - MAX_SKEW_SEC)) throw rejectToken('nbf');
  if (typeof c.sub !== 'string' || !c.sub) throw rejectToken('sub');
  return c as JwtClaims;
}
