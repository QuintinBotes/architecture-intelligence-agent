// Audit events follow the allowlist in docs/operations.md: pseudonymous handles, operation, purpose,
// gate result, error class, policy epoch, timing and versions. Handles are HMACs under a per-tenant
// key, so they cannot be reversed, guessed from IDs or joined across tenants. Callers pass raw
// identifiers only into `record`, which keeps nothing but their handles; no question, title,
// snippet, URL, prompt or error message is ever a field.
import { createHmac } from 'node:crypto';
import type { Principal, Purpose } from '../model.ts';

export const AUDIT_RETENTION_DAYS = 90;
/** Where token rejections go: no tenant is known yet. Not a valid tenant name, so no tenant can be configured as it. */
export const SYSTEM_PARTITION = '-system';
export const AUDIT_FIELDS = ['id', 'requestId', 'at', 'operation', 'principal', 'item', 'purpose', 'gate', 'errorClass', 'epoch', 'ms', 'versions', 'retainUntil'] as const;

export interface AuditEvent {
  id: string;
  requestId: string;
  at: string;
  operation: 'authenticate' | 'review' | 'decide' | 'lookup' | 'queryEvidence' | 'impactPaths' | 'compareSnapshots' | 'draftPacket' | 'resolveCitation' | 'checkRules' | 'workflow';
  principal: string | null;
  item: string | null;
  purpose: Purpose | null;
  gate: 'pass' | 'fail' | 'allow' | 'deny' | 'unknown' | 'absent';
  errorClass: string | null; // a PublicError code or, for 'authenticate', TOKEN_<reason>; never a message
  epoch: number | null;
  ms: number | null;
  versions: Record<string, string> | null;
  retainUntil: string;
}

export interface AuditInput {
  operation: AuditEvent['operation'];
  gate: AuditEvent['gate'];
  principal?: Principal;
  item?: string; // raw item key; only its handle is kept
  purpose?: Purpose;
  errorClass?: string;
  epoch?: number;
  ms?: number;
  versions?: Record<string, string>;
}

/** One request's audit events. `masterKey` is the deployment secret; each tenant gets a derived key. */
export class AuditLog {
  readonly events: AuditEvent[] = [];
  readonly #key: Buffer;
  readonly #requestId: string;
  readonly #now: () => Date;
  readonly #configured: boolean;
  /** `configured`: false when `masterKey` is a random per-run key, so its handles do not belong in output. */
  constructor(masterKey: string, tenant: string, requestId: string, now = () => new Date(), configured = true) {
    this.#key = createHmac('sha256', masterKey).update(`tenant|${tenant}`).digest();
    this.#requestId = requestId;
    this.#now = now;
    this.#configured = configured;
  }

  #handle(kind: string, value: string) { return createHmac('sha256', this.#key).update(`${kind}|${value}`).digest('hex').slice(0, 24); }

  principalHandle(p: Principal) { return this.#handle('principal', `${p.issuer}|${p.subject}`); }

  /**
   * The requester as packets and views name it (#27): the audit's keyed handle, and only under a configured
   * deployment key. With a random per-run key, null, so output stays byte-identical across runs.
   */
  requesterHandle(p: Principal) { return this.#configured ? this.principalHandle(p) : null; }

  record(e: AuditInput) {
    const at = this.#now();
    this.events.push({
      id: `${this.#requestId}:${this.events.length}`, requestId: this.#requestId, at: at.toISOString(), operation: e.operation,
      principal: e.principal ? this.principalHandle(e.principal) : null,
      item: e.item === undefined ? null : this.#handle('item', e.item),
      purpose: e.purpose ?? null, gate: e.gate, errorClass: e.errorClass ?? null, epoch: e.epoch ?? null, ms: e.ms ?? null, versions: e.versions ?? null,
      retainUntil: new Date(at.getTime() + AUDIT_RETENTION_DAYS * 86_400_000).toISOString(),
    });
  }
}
