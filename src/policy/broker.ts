// The policy broker: the one path to source authorization (FR-005). Every decision is asked live of
// the source authority and nothing is cached, so no grant outlives its request. Offline, failing
// or unrecognized answers become 'unknown', and only 'allow' allows (FR-004).
import type { SourceAuthority, SourceRef } from '../authz.ts';
import type { Decision, Principal, Purpose } from '../model.ts';
import type { AuditLog } from './audit.ts';

export class PolicyBroker {
  readonly #authority: SourceAuthority;
  readonly audit: AuditLog | undefined;
  constructor(authority: SourceAuthority, audit?: AuditLog) {
    this.#authority = authority;
    this.audit = audit;
  }

  get epoch() { return this.#authority.epoch; }

  decide(principal: Principal, ref: SourceRef, purpose: Purpose): { result: Decision; epoch: number } {
    let result: Decision = 'unknown';
    try {
      const r = this.#authority.check(principal, ref, purpose);
      if (r === 'allow' || r === 'deny') result = r;
    } catch { /* source outage: unknown */ }
    const epoch = this.#authority.epoch;
    this.audit?.record({ operation: 'decide', principal, item: `${ref.instance}|${ref.nativeId}|${ref.revision}`, purpose, gate: result, epoch });
    return { result, epoch };
  }

  allows(principal: Principal, ref: SourceRef, purpose: Purpose): boolean {
    return this.decide(principal, ref, purpose).result === 'allow';
  }
}
