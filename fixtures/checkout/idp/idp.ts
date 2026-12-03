// TEST-ONLY synthetic identity provider. The signing key is derived from the public seed below,
// so anyone can rebuild it: it proves nothing outside these tests and must never be trusted.
// Usage: node fixtures/checkout/idp/idp.ts <subject>   prints a token valid for one hour
import { createECDH, createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ISSUER = 'https://idp.x.test';
export const AUDIENCE = 'archintel-review';
export const KID = 'test-only-es256-1';
const SEED = 'archintel synthetic TEST-ONLY idp key 1 (public seed, not a secret)';

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const d = createHash('sha256').update(SEED).digest();
const ecdh = createECDH('prime256v1');
ecdh.setPrivateKey(d);
const pub = ecdh.getPublicKey(); // 0x04 || x || y
export const publicJwk = { kty: 'EC', crv: 'P-256', kid: KID, alg: 'ES256', use: 'sig', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) };
export const testKey: KeyObject = createPrivateKey({ key: { ...publicJwk, d: b64u(d) }, format: 'jwk' });

/** Sign claims as a JWT. Header fields override the defaults, so tests can forge bad headers. */
export function mint(claims: Record<string, unknown>, header: Record<string, unknown> = {}, key: KeyObject = testKey): string {
  const signed = `${b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: KID, ...header }))}.${b64u(JSON.stringify(claims))}`;
  return `${signed}.${b64u(sign('sha256', Buffer.from(signed), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const now = Math.floor(Date.now() / 1000);
  process.stdout.write(mint({ iss: ISSUER, aud: AUDIENCE, sub: process.argv[2] ?? 'sub-0001', iat: now, exp: now + 3600 }) + '\n');
}
