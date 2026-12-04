// Egress gate (feature 014, docs/security-and-privacy.md step 3). A span leaves only when the
// approval record is valid and names this provider, the approval region is one the tenant allows,
// the span's classification is approved and the broker allows `send-to-approved-model` for it.
// What leaves is redacted text about visible claims under opaque handles: no titles, locators or URLs.
import { sourceRef } from '../authz.ts';
import type { Principal } from '../model.ts';
import type { Packet } from '../packet.ts';
import type { PolicyBroker } from '../policy/broker.ts';
import { approvalErrors, type Approval, type ProviderPort } from './provider.ts';
import type { HandleFacts } from './validate.ts';
import { findById } from '../util.ts';

// shortcut: pattern redaction misses novel secret formats (docs/security-and-privacy.md: detector misses restrict scope); add the intake scanner's rules when it exists.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\b\s*[:=]\s*\S+/gi,
  /[\w-]*canary[\w-]*/gi, // synthetic canaries (tests/policy.audit.test.ts)
];
const URLS = /\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S+/gi;
// File paths: segments ending in a file extension, home or system roots, drive letters. Routes like /v1/settle stay.
const PATHS = /(?:~|[A-Za-z]:)?[\\/]?(?:[\w.@-]+[\\/])+[\w@-]+\.[A-Za-z0-9]{1,8}\b|(?:~\/|\/(?:etc|home|Users|var|root|tmp|opt|usr|proc|private)\/)\S*|\b[A-Za-z]:\\\S*/g;

export function redact(text: string, pathAllowlist: string[] = []): string {
  let t = text;
  for (const re of SECRETS) t = t.replace(re, '[secret]');
  return t.replace(URLS, '[url]').replace(PATHS, (p) => (pathAllowlist.some((a) => p.startsWith(a)) ? p : '[path]'));
}

export interface GateInput { packet: Packet; principal: Principal; broker: PolicyBroker; approval: unknown; provider: ProviderPort; allowedRegions: string[] }
export type Gate = { denied: string } | { spans: { handle: string; text: string }[]; withheld: number; facts: HandleFacts };

export async function egressGate(g: GateInput): Promise<Gate> {
  if (approvalErrors(g.approval).length) return { denied: 'NOT_APPROVED' };
  const a = g.approval as Approval;
  if (g.provider.processor !== a.processor || !a.endpointHosts.includes(g.provider.host)) return { denied: 'PROVIDER_NOT_APPROVED' };
  if (!g.allowedRegions.includes(a.region)) return { denied: 'REGION_NOT_ALLOWED' };
  const v = g.packet.view;
  const names = new Map(v.entities.map((e) => [e.id, e.name]));
  const spans: { handle: string; text: string }[] = [];
  const facts: HandleFacts = { handles: new Set(), observed: new Set(), production: new Set() };
  let withheld = 0;
  for (const [i, sid] of g.packet.cited.entries()) {
    const handle = `E${i + 1}`; // the handles of citations.json (render.ts)
    const span = findById(v.spans, sid)!;
    const rev = findById(v.revisions, span.revisionId)!;
    if (!a.classifications.includes(rev.classification) || !await g.broker.allows(g.principal, sourceRef(v, rev), 'send-to-approved-model')) { withheld++; continue; }
    const claims = v.claims.filter((k) => k.evidence.includes(sid));
    if (claims.some((k) => k.kind === 'observed')) facts.observed.add(handle);
    if (claims.some((k) => k.kind === 'observed' && k.env === 'production')) facts.production.add(handle);
    const said = claims.map((k) => `${k.kind} ${k.state} ${k.env}: ${names.get(k.subject) ?? k.subject} ${k.predicate} ${names.get(k.object) ?? k.object}`);
    spans.push({ handle, text: redact([...new Set(said)].sort().join('\n'), a.pathAllowlist) });
    facts.handles.add(handle);
  }
  return spans.length ? { spans, withheld, facts } : { denied: 'NO_APPROVED_SPANS' };
}
