// Model provider port (feature 014, ADR-007). Nothing here is enabled by default: HttpsProvider
// refuses to exist without a valid approval record, and the repository holds none. This file is
// the only place in src/ allowed to use the network (tests/synthesis.test.ts checks).
import type { Revision } from '../model.ts';
import { PublicError } from '../util.ts';

export const PROMPT_VERSION = 'synth1';

/** Everything a provider ever receives: fixed instructions, redacted text and opaque handles. No tools. */
export interface ProviderRequest {
  promptVersion: string;
  instructions: string;
  task: string;
  claimSchemaVersion: '1';
  concern: string;
  constraints: Record<string, string>;
  spans: { handle: string; text: string }[];
  repair?: string[]; // error codes of the rejected answer, never its text
}
export interface ProviderResponse { text: string; costUsd?: number }
export interface ProviderPort {
  readonly processor: string;
  readonly host: string;
  complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse>;
}

/** The ADR-007 decision as data: who processes, where, for what, which classes, at what cost, approved by whom. */
export interface Approval {
  processor: string;
  region: string;
  purpose: 'send-to-approved-model';
  classifications: Revision['classification'][];
  spendCapUsd: number;
  perCallMaxUsd: number; // reserved before each call and kept on failure
  endpoint: string;
  endpointHosts: string[];
  pathAllowlist?: string[];
  approvedBy: { security: string; privacy: string; procurement: string; dataOwner: string };
  expiresAt: string;
}

const KEYS = ['processor', 'region', 'purpose', 'classifications', 'spendCapUsd', 'perCallMaxUsd', 'endpoint', 'endpointHosts', 'pathAllowlist', 'approvedBy', 'expiresAt'];
const APPROVERS = ['security', 'privacy', 'procurement', 'dataOwner'];
const CLASSES = ['public', 'internal', 'restricted'];

/** Reasons an approval record is not usable; empty means valid. Unknown fields reject the record. */
export function approvalErrors(x: unknown, now = new Date()): string[] {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return ['MISSING'];
  const a = x as Record<string, unknown>;
  const str = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const strs = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(str);
  const pos = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const errs = Object.keys(a).filter((k) => !KEYS.includes(k)).map((k) => `EXTRA_FIELD:${k}`);
  if (!str(a.processor)) errs.push('BAD:processor');
  if (!str(a.region)) errs.push('BAD:region');
  if (a.purpose !== 'send-to-approved-model') errs.push('BAD:purpose');
  if (!strs(a.classifications) || !(a.classifications as string[]).every((c) => CLASSES.includes(c))) errs.push('BAD:classifications');
  if (!pos(a.spendCapUsd)) errs.push('BAD:spendCapUsd');
  if (!pos(a.perCallMaxUsd) || (a.perCallMaxUsd as number) > (a.spendCapUsd as number)) errs.push('BAD:perCallMaxUsd');
  if (!strs(a.endpointHosts)) errs.push('BAD:endpointHosts');
  let url: URL | null = null;
  try { url = new URL(a.endpoint as string); } catch { /* reported below */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password || !strs(a.endpointHosts) || !(a.endpointHosts as string[]).includes(url.hostname)) errs.push('BAD:endpoint');
  if (a.pathAllowlist !== undefined && !(Array.isArray(a.pathAllowlist) && a.pathAllowlist.every(str))) errs.push('BAD:pathAllowlist');
  const by = a.approvedBy as Record<string, unknown> | undefined;
  if (!by || typeof by !== 'object' || Object.keys(by).length !== APPROVERS.length || !APPROVERS.every((r) => str(by[r]))) errs.push('BAD:approvedBy');
  if (!str(a.expiresAt) || !(Date.parse(a.expiresAt as string) > now.getTime())) errs.push('EXPIRED');
  return errs;
}

/** The only network path. Construction fails unless the approval record is present and valid. */
export class HttpsProvider implements ProviderPort {
  readonly processor: string;
  readonly host: string;
  readonly #url: URL;
  constructor(approval: unknown, now = new Date()) {
    if (approvalErrors(approval, now).length) throw new PublicError('NOT_APPROVED', 'Model egress is not approved for this deployment.');
    const a = approval as Approval;
    this.#url = new URL(a.endpoint);
    this.processor = a.processor;
    this.host = this.#url.hostname;
  }
  async complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    // shortcut: vendor-neutral JSON POST with no credential; replace with the processor's adapter and a managed secret once ADR-007 names it.
    const res = await fetch(this.#url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal, redirect: 'error' });
    if (!res.ok) throw new PublicError('UNAVAILABLE', 'The model provider did not answer.');
    return { text: await res.text() }; // cost unknown: the per-call reserve stays charged
  }
}

/** Test double: records every payload it is sent and answers with `respond`. */
export class MockProvider implements ProviderPort {
  readonly payloads: ProviderRequest[] = [];
  readonly respond: (req: ProviderRequest, call: number, signal: AbortSignal) => ProviderResponse | Promise<ProviderResponse>;
  readonly processor: string;
  readonly host: string;
  constructor(respond: MockProvider['respond'], processor = 'mock-processor', host = 'model.example.test') {
    this.respond = respond;
    this.processor = processor;
    this.host = host;
  }
  async complete(req: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    this.payloads.push(structuredClone(req));
    return this.respond(req, this.payloads.length, signal);
  }
}
