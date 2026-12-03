// Who is asking: a verified token, bound to a tenant by its issuer and to source identities by its
// immutable subject. The tenant never comes from a request or a token claim; email is never an identity.
import type { Principal } from '../model.ts';
import { sha256 } from '../util.ts';
import { decodeJwt, rejectToken, verifyJwt, type Jwks } from './token.ts';

/** An issuer this deployment trusts, and the one tenant it speaks for. */
export interface IssuerTrust { issuer: string; tenant: string; audience: string; jwks: Jwks }

export const principalOf = (tenant: string, issuer: string, subject: string): Principal =>
  ({ tenant, issuer, subject, handle: sha256(`${issuer}|${subject}`).slice(7, 19) });

/** `now` in seconds since the epoch. Throws UNAUTHENTICATED before anything else runs. */
export function authenticate(token: string, trusted: IssuerTrust[], now: number): Principal {
  const iss = decodeJwt(token).payload.iss; // unverified: only selects which key set must verify it
  const trust = trusted.find((t) => t.issuer === iss);
  if (!trust) throw rejectToken('iss');
  const claims = verifyJwt(token, trust.jwks, { issuer: trust.issuer, audience: trust.audience, now });
  return principalOf(trust.tenant, trust.issuer, claims.sub);
}
