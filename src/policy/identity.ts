// Who is asking: a verified token, bound to a tenant by its issuer and to source identities by its
// immutable subject. The tenant never comes from a request or a token claim; email is never an identity.
import { randomUUID } from 'node:crypto';
import type { Principal } from '../model.ts';
import { PublicError } from '../util.ts';
import { AuditLog, SYSTEM_PARTITION, type AuditEvent } from './audit.ts';
import { decodeJwt, rejectToken, verifyJwt, type Jwks } from './token.ts';

/** An issuer this deployment trusts, and the one tenant it speaks for. */
export interface IssuerTrust { issuer: string; tenant: string; audience: string; jwks: Jwks }

export const principalOf = (tenant: string, issuer: string, subject: string): Principal => ({ tenant, issuer, subject });

/** `now` in seconds since the epoch. Throws UNAUTHENTICATED before anything else runs. */
export function authenticate(token: string, trusted: IssuerTrust[], now: number): Principal {
  const iss = decodeJwt(token).payload.iss; // unverified: only selects which key set must verify it
  const trust = trusted.find((t) => t.issuer === iss);
  if (!trust) throw rejectToken('iss');
  const claims = verifyJwt(token, trust.jwks, { issuer: trust.issuer, audience: trust.audience, now });
  return principalOf(trust.tenant, trust.issuer, claims.sub);
}

/**
 * `authenticate`, and on rejection `append` one event for SYSTEM_PARTITION (#28). No tenant is known, and an
 * unverified `iss` must not pick one, so no tenant's trail is written. The event holds the rejection reason
 * class, timing and, only if this deployment trusts the claimed issuer, that issuer's handle; nothing else.
 */
export async function authenticateAudited(token: string, trusted: IssuerTrust[], now: number, auditKey: string,
  append: (events: AuditEvent[]) => Promise<void>): Promise<Principal> {
  const started = performance.now();
  try {
    return authenticate(token, trusted, now);
  } catch (e) {
    if (!(e instanceof PublicError)) throw e;
    let iss: unknown;
    try { iss = decodeJwt(token).payload.iss; } catch { /* malformed: no issuer */ }
    const log = new AuditLog(auditKey, SYSTEM_PARTITION, randomUUID());
    log.record({
      operation: 'authenticate', gate: 'fail', errorClass: `TOKEN_${String((e as { reason?: string }).reason ?? 'unknown').toUpperCase()}`,
      item: trusted.some((t) => t.issuer === iss) ? `issuer|${iss}` : undefined, ms: Math.round(performance.now() - started),
    });
    await append(log.events);
    throw e;
  }
}
