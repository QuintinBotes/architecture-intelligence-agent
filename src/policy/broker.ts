// The policy broker: the one path to source authorization (FR-005). Every decision is asked of the
// source authority; a live authority shares a decision only within one request, i.e. one broker.
// Offline, failing or unrecognized answers become 'unknown', and only 'allow' allows (FR-004).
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

  async decide(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<{ result: Decision; epoch: number }> {
    let result: Decision = 'unknown';
    try {
      const r = await this.#authority.check(principal, ref, purpose, this); // one broker per request
      if (r === 'allow' || r === 'deny') result = r;
    } catch { /* source outage: unknown */ }
    const epoch = this.#authority.epoch;
    this.audit?.record({ operation: 'decide', principal, item: `${ref.instance}|${ref.nativeId}|${ref.revision}`, purpose, gate: result, epoch });
    return { result, epoch };
  }

  /** The same authority and audit in a new request scope, so live authorities ask the source again. */
  fresh() { return new PolicyBroker(this.#authority, this.audit); }

  async allows(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<boolean> {
    return (await this.decide(principal, ref, purpose)).result === 'allow';
  }
}
