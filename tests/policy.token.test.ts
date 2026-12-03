// Feature 005 T003: negative token matrix (FR-001, SC-001). Each forged token differs from a valid
// control in exactly one way, so a rejection proves that check, not an incidental one.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { AUDIENCE, ISSUER, KID, mint, publicJwk } from '../fixtures/checkout/idp/idp.ts';
import { fixturePath } from '../src/ingest.ts';
import { MAX_SKEW_SEC, verifyJwt, type Jwks } from '../src/policy/token.ts';
import { PublicError } from '../src/util.ts';

const NOW = 1_800_000_000;
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const JWKS: Jwks = { keys: [publicJwk, { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'test-only-rs256-1', alg: 'RS256', use: 'sig' }] };
const claims = (over: Record<string, unknown> = {}) => ({ iss: ISSUER, aud: AUDIENCE, sub: 'sub-0001', iat: NOW, exp: NOW + 300, ...over });
const verify = (token: string, now = NOW) => verifyJwt(token, JWKS, { issuer: ISSUER, audience: AUDIENCE, now });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** Rejected with the one public error every bad token gets, for the expected internal reason. */
function rejects(token: string, reason: string, now = NOW) {
  assert.throws(() => verify(token, now), (e: unknown) =>
    e instanceof PublicError && e.code === 'UNAUTHENTICATED' && e.message === 'The request could not be authenticated.'
    && (e as { reason?: string }).reason === reason);
}

describe('token verification (FR-001)', () => {
  test('controls: valid ES256 and RS256 tokens are accepted; audience may be a list', () => {
    assert.equal(verify(mint(claims())).sub, 'sub-0001');
    assert.equal(verify(mint(claims(), { alg: 'RS256', kid: 'test-only-rs256-1' }, rsa.privateKey)).sub, 'sub-0001');
    assert.equal(verify(mint(claims({ aud: ['other', AUDIENCE] }))).sub, 'sub-0001');
  });

  test('the committed jwks.json is the public half of the synthetic test key', () => {
    assert.deepEqual(JSON.parse(readFileSync(fixturePath('checkout', 'idp', 'jwks.json'), 'utf8')), { keys: [publicJwk] });
  });

  test('expired beyond the skew bound is rejected; within it is accepted (edge: bounded clock skew)', () => {
    rejects(mint(claims({ exp: NOW - MAX_SKEW_SEC })), 'exp');
    assert.ok(verify(mint(claims({ exp: NOW - MAX_SKEW_SEC + 1 }))));
    assert.equal(MAX_SKEW_SEC, 60);
  });

  test('not-yet-valid (nbf in the future beyond skew) is rejected; within skew is accepted', () => {
    rejects(mint(claims({ nbf: NOW + MAX_SKEW_SEC + 1 })), 'nbf');
    assert.ok(verify(mint(claims({ nbf: NOW + MAX_SKEW_SEC }))));
  });

  test('wrong issuer and wrong audience are rejected', () => {
    rejects(mint(claims({ iss: 'https://evil.x.test' })), 'iss');
    rejects(mint(claims({ aud: 'some-other-app' })), 'aud');
  });

  test('bad signature: payload changed after signing is rejected', () => {
    const [h, , s] = mint(claims()).split('.');
    rejects(`${h}.${b64(claims({ sub: 'sub-0002' }))}.${s}`, 'signature');
  });

  test('unsigned tokens are rejected: alg none, empty signature, HS256 with the public key as secret', () => {
    rejects(`${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims())}.`, 'alg');
    rejects(`${b64({ alg: 'none', kid: KID })}.${b64(claims())}.`, 'alg');
    const [h, p] = mint(claims()).split('.');
    rejects(`${h}.${p}.`, 'signature');
    rejects(`${b64({ alg: 'HS256', kid: KID })}.${p}.AAAA`, 'alg');
  });

  test('unknown kid, and a key used with an algorithm of the wrong type, are rejected', () => {
    rejects(mint(claims(), { kid: 'nope' }), 'kid');
    rejects(mint(claims(), { alg: 'RS256' }), 'alg'); // EC key named by kid, RS256 in header
    rejects(mint(claims(), { crit: ['exp'] }), 'crit');
  });

  test('missing subject or expiry is rejected; an email is never a substitute for the subject', () => {
    const { sub: _s, ...noSub } = claims();
    rejects(mint({ ...noSub, email: 'reviewer@x.test' }), 'sub');
    const { exp: _e, ...noExp } = claims();
    rejects(mint(noExp), 'exp');
  });

  test('malformed and oversized tokens are rejected', () => {
    for (const t of ['', 'a.b', 'a.b.c.d', '!!.??.**', `${b64('x')}.${b64(claims())}.AA`, `${b64([1])}.${b64(claims())}.AA`]) rejects(t, 'malformed');
    rejects(mint(claims({ pad: 'x'.repeat(9000) })), 'malformed');
  });
});
