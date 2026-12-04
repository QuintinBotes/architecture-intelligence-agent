// Connector port v1 (docs/ingestion-spec.md). Read-only by construction: no operation writes upstream.
import type { Decision, Principal, Purpose } from '../model.ts';
import type { SourceRef } from '../authz.ts';

export interface Capabilities {
  version: string; history: boolean; deletes: boolean; delegatedAuth: boolean; formats: string[];
  limits: { pageSize: number; maxBytes: number };
}
/** One revision of one source item. `authoredAt` is the source order that decides which head is newer. */
export interface ItemRef {
  instance: string; nativeId: string; kind: 'file' | 'page';
  parent: string; // repo:<name> or the page's space: the authorization scope
  revision: string; // commit SHA or page version
  authoredAt: string;
}
export interface Page<T> { entries: T[]; next?: string; watermark?: string; completeness: 'complete' | 'partial' }
export interface Change { op: 'upsert' | 'rename' | 'revoke' | 'delete' | 'rescan'; at: string; ref: ItemRef; from?: ItemRef }
export interface Access { ref: ItemRef; accessState: 'ok' | 'denied' }

export interface Connector {
  capabilities(): Capabilities;
  discover(scope: string, cursor?: string): Promise<Page<ItemRef>>;
  /** Bytes of one revision; null when over the size cap (flagged, never truncated). */
  read(ref: ItemRef): Promise<Buffer | null>;
  authorize(principal: Principal, ref: SourceRef, purpose: Purpose): Promise<Decision>;
  /** Changes at or after `since`, ordered by (at, nativeId, revision). A cursor carries its own query. */
  changes(scope: string, since?: string, cursor?: string): Promise<Page<Change>>;
  reconcile(scope: string, cursor?: string): Promise<Page<Access>>;
}

export type ErrorClass = 'rate-limited' | 'timeout' | 'forbidden' | 'not-found' | 'expired' | 'malformed' | 'oversize'
  | 'unsupported'; // excluded by the support matrix (binary, LFS, submodule, symlink): listed, not a coverage gap
/** A source failure as a class; never carries source text. */
export class SourceError extends Error {
  readonly errorClass: ErrorClass;
  readonly retryAfterMs?: number;
  attempts = 1;
  constructor(errorClass: ErrorClass, retryAfterMs?: number) {
    super(`source error: ${errorClass}`);
    this.errorClass = errorClass;
    this.retryAfterMs = retryAfterMs;
  }
}
export const TRANSIENT: ErrorClass[] = ['rate-limited', 'timeout'];
