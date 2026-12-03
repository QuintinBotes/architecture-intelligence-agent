// Typed service (feature 015): the gated operations of docs/data-and-api-contracts.md, and the only
// thing the HTTP and MCP adapters call. Every operation takes the caller's bearer token and verifies
// it first, so no adapter can pass an unverified principal and the tenant comes from the issuer.
// Inputs are checked against closed field lists: unknown fields (a `principal`, a `tenant`) are refused.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compare, type GapRow } from './analysis.ts';
import { authorizedView, FixtureAuthority, sourceRef, type AuthorityConfig, type SourceAuthority } from './authz.ts';
import type { Ingest } from './ingest.ts';
import { loadIngest, openLedger, type Ledger } from './ledger/port.ts';
import type { Coverage, Principal, Purpose, Revision, Selector } from './model.ts';
import { reviewPacket, type Packet, type PacketRequest } from './packet.ts';
import { AuditLog, SYSTEM_PARTITION, type AuditEvent } from './policy/audit.ts';
import { PolicyBroker } from './policy/broker.ts';
import { authenticateAudited, type IssuerTrust } from './policy/identity.ts';
import { impactPaths, type PathsRequest, type PathsResult } from './retrieval/edges.ts';
import { queryEvidence, requestId, type Envelope, type EvidenceRequest, type EvidenceResult } from './retrieval/lexical.ts';
import { PublicError } from './util.ts';

const MAX_TEXT = 1024, MAX_ITEMS = 16;
type Field = { type: 'string' | 'integer' | 'string[]' | 'object'; required?: boolean; enum?: readonly string[] };

export const OPERATIONS = {
  queryEvidence: {
    description: 'Up to 12 evidence spans the caller may see for a concern, ranked lexically, with locators.',
    fields: { concern: { type: 'string', required: true }, query: { type: 'string' }, snapshotId: { type: 'string' }, limit: { type: 'integer' } },
  },
  impactPaths: {
    description: 'Typed-edge paths from an entity over visible evidence, at most 2 hops.',
    fields: { entityId: { type: 'string', required: true }, direction: { type: 'string', required: true, enum: ['in', 'out'] }, predicates: { type: 'string[]' }, maxHops: { type: 'integer' } },
  },
  compareSnapshots: {
    description: 'Typed gap rows between two visible snapshots (baseline and target).',
    fields: { baselineId: { type: 'string', required: true }, targetId: { type: 'string', required: true } },
  },
  draftPacket: {
    description: 'The review packet (gaps, impact, options, proposed ADR) as local files for a human to review. Writes nothing.',
    fields: { constraints: { type: 'object' } },
  },
  resolveCitation: {
    description: 'Re-authorize one cited span handle for a purpose and return its locator, or a generic unavailable.',
    fields: { opaqueHandle: { type: 'string', required: true }, purpose: { type: 'string', required: true, enum: ['retrieve', 'cite', 'export'] } },
  },
} as const satisfies Record<string, { description: string; fields: Record<string, Field> }>;
export type Operation = keyof typeof OPERATIONS;
export const isOperation = (op: string): op is Operation => Object.hasOwn(OPERATIONS, op);

const fieldsOf = (op: Operation): Record<string, Field> => OPERATIONS[op].fields;
const SCHEMA = {
  string: { type: 'string', maxLength: MAX_TEXT },
  integer: { type: 'integer' },
  'string[]': { type: 'array', items: { type: 'string', maxLength: MAX_TEXT }, maxItems: MAX_ITEMS },
  object: { type: 'object', additionalProperties: { type: 'string', maxLength: MAX_TEXT }, maxProperties: MAX_ITEMS },
};
/** JSON Schema of an operation's input (MCP `inputSchema`). */
export function inputSchema(op: Operation) {
  const f = fieldsOf(op);
  return {
    type: 'object', additionalProperties: false, required: Object.keys(f).filter((k) => f[k].required),
    properties: Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.enum ? { ...SCHEMA[x.type], enum: x.enum } : SCHEMA[x.type]])),
  };
}

const text = (v: unknown) => typeof v === 'string' && v.length <= MAX_TEXT;
const CHECK: Record<Field['type'], (v: unknown) => boolean> = {
  string: text,
  integer: Number.isSafeInteger,
  'string[]': (v) => Array.isArray(v) && v.length <= MAX_ITEMS && v.every(text),
  object: (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= MAX_ITEMS && Object.values(v).every(text),
};
function validate(op: Operation, input: unknown) {
  const f = fieldsOf(op);
  const ok = !!input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every((k) => Object.hasOwn(f, k))
    && Object.entries(f).every(([k, x]) => {
      const v = (input as Record<string, unknown>)[k];
      return v === undefined ? !x.required : CHECK[x.type](v) && (!x.enum || x.enum.includes(v as string));
    });
  if (!ok) throw new PublicError('BAD_REQUEST', 'The request is not valid.');
}

export interface CompareRequest { baselineId: string; targetId: string }
export interface CompareResult extends Envelope { baselineId: string; targetId: string; gaps: GapRow[] }
export interface DraftRequest { constraints?: Record<string, string> }
export interface DraftResult extends Envelope {
  reviewRequired: true; abstained: string | null; policyEpoch: number;
  baseline: Packet['baseline']; target: Packet['target']; cited: string[]; files: Record<string, string>;
}
export interface CitationRequest { opaqueHandle: string; purpose: 'retrieve' | 'cite' | 'export' }
export interface CitationResult extends Envelope {
  handle: string; locator: string; selector: Selector; revision: string; current: boolean; kind: string; scope: string; title: string | null;
}

/** Each operation: (bearer token, request) → response envelope, or a PublicError. */
export interface Service {
  queryEvidence(token: string, req: EvidenceRequest): Promise<EvidenceResult>;
  impactPaths(token: string, req: PathsRequest): Promise<PathsResult>;
  compareSnapshots(token: string, req: CompareRequest): Promise<CompareResult>;
  draftPacket(token: string, req: DraftRequest): Promise<DraftResult>;
  resolveCitation(token: string, req: CitationRequest): Promise<CitationResult>;
}

export interface ServiceDeps {
  ledger: Ledger;
  authority: SourceAuthority;
  trust: IssuerTrust[];
  auditKey?: string; // deployment secret for audit handles; random (unlinkable across runs) when absent
  hooks?: PacketRequest['hooks']; // tests only
}

interface Ctx { principal: Principal; ingest: Ingest; audit: AuditLog; broker: PolicyBroker; asOf: string }

const unavailable = () => new PublicError('NOT_FOUND', 'The requested item is not available to this requester.');
const coverageOf = (revs: Revision[]): Coverage =>
  !revs.length ? 'unsupported' : revs.some((r) => r.coverage !== 'supported') ? 'partial' : 'supported';

export function createService(deps: ServiceDeps): Service {
  const key = deps.auditKey ?? randomBytes(32).toString('hex');
  const gated = <Req, Res>(op: Operation, body: (c: Ctx, req: Req) => Res) => async (token: string, req: Req): Promise<Res> => {
    // Before input or tenant data is touched; a rejection is recorded only in the tenant-less partition.
    const principal = await authenticateAudited(token, deps.trust, Date.now() / 1000, key, (events) => deps.ledger.appendAudit(SYSTEM_PARTITION, events));
    const audit = new AuditLog(key, principal.tenant, randomUUID(), undefined, deps.auditKey !== undefined);
    const started = performance.now();
    let errorClass: string | undefined, versions: Record<string, string> | undefined;
    try {
      validate(op, req);
      const ingest = await loadIngest(deps.ledger, principal.tenant);
      versions = ingest.versions;
      return body({ principal, ingest, audit, broker: new PolicyBroker(deps.authority, audit), asOf: ingest.scenario.asOf }, req);
    } catch (e) {
      errorClass = e instanceof PublicError ? e.code : 'INTERNAL';
      throw e;
    } finally {
      audit.record({ operation: op, principal, gate: errorClass ? 'fail' : 'pass', errorClass, ms: Math.round(performance.now() - started), versions });
      await deps.ledger.appendAudit(principal.tenant, audit.events);
    }
  };
  const view = (c: Ctx, purposes: Purpose[]) => authorizedView(c.ingest.corpus, c.principal, c.broker, purposes);

  return {
    queryEvidence: gated('queryEvidence', (c, req: EvidenceRequest) => queryEvidence(view(c, ['retrieve']), req, c)),
    impactPaths: gated('impactPaths', (c, req: PathsRequest) => impactPaths(view(c, ['retrieve']), req, c)),

    compareSnapshots: gated('compareSnapshots', (c, req: CompareRequest): CompareResult => {
      const v = view(c, ['retrieve']);
      // Hidden and nonexistent snapshots look the same. shortcut: no SCOPE_MISMATCH/AMBIGUOUS_MAPPING yet; add with feature 012's workflows.
      const [b, t] = [req.baselineId, req.targetId].map((id) => v.snapshots.find((s) => s.id === id));
      if (!b || !t) throw unavailable();
      const coverage = coverageOf(v.revisions.filter((r) => b.revisionIds.includes(r.id) || t.revisionIds.includes(r.id)));
      return {
        schemaVersion: '1', requestId: requestId(c, 'compareSnapshots', b.id, t.id), asOf: c.asOf, coverage, partial: coverage === 'partial',
        baselineId: b.id, targetId: t.id, gaps: compare(v, b, t, c.asOf),
      };
    }),

    draftPacket: gated('draftPacket', (c, req: DraftRequest): DraftResult => {
      // The same authorize → build → recheck-before-render loop as `archintel review`.
      const { packet, files } = reviewPacket({ ingest: c.ingest, authority: deps.authority, principal: c.principal, audit: c.audit, constraints: req.constraints, hooks: deps.hooks });
      const coverage = packet.abstained ? 'unsupported' : coverageOf(packet.view.revisions);
      return {
        schemaVersion: '1', requestId: requestId(c, 'draftPacket', req.constraints ?? null), asOf: c.asOf, coverage, partial: coverage === 'partial',
        reviewRequired: true, abstained: packet.abstained, policyEpoch: packet.policyEpoch, baseline: packet.baseline, target: packet.target, cited: packet.cited, files,
      };
    }),

    resolveCitation: gated('resolveCitation', (c, req: CitationRequest): CitationResult => {
      const corpus = c.ingest.corpus;
      const span = corpus.spans.find((s) => s.id === req.opaqueHandle);
      const rev = span && corpus.revisions.find((r) => r.id === span.revisionId);
      const item = rev && corpus.items.find((i) => i.id === rev.itemId);
      const usable = !!item && item.lifecycle === 'active' && rev!.coverage !== 'unavailable';
      // Checked live for this requester, this span's own revision and the purpose, plus retrieve.
      const ref = usable ? sourceRef(corpus, rev!) : null;
      if (ref && [...new Set<Purpose>(['retrieve', req.purpose])].every((p) => c.broker.allows(c.principal, ref, p))) {
        return {
          schemaVersion: '1', requestId: requestId(c, 'resolveCitation', span!.id, req.purpose), asOf: c.asOf, coverage: rev!.coverage, partial: rev!.coverage === 'partial',
          handle: span!.id, locator: span!.sourceLocator, selector: span!.selector, revision: rev!.nativeRevision, current: ref.isCurrent,
          kind: item!.kind, scope: `${item!.instance}/${ref.scope}`, title: rev!.title,
        };
      }
      if (!ref) c.audit.record({ operation: 'lookup', principal: c.principal, item: req.opaqueHandle, purpose: req.purpose, gate: 'absent' });
      throw unavailable();
    }),
  };
}

/** A rejected token's audit sink before the ledger is open: opened for that one tenant-less append only. */
export const appendRejection = (ledgerUrl: string) => async (events: AuditEvent[]) => {
  const ledger = await openLedger(ledgerUrl);
  try { await ledger.appendAudit(SYSTEM_PARTITION, events); } finally { await ledger.close(); }
};

/** The service as `archintel serve` / `mcp` run it: files on disk, token (if given) verified before the ledger opens. */
export async function openService(files: { ledger: string; authority: string; jwks: string }, token?: string) {
  const cfg = JSON.parse(readFileSync(files.authority, 'utf8')) as AuthorityConfig;
  const trust: IssuerTrust[] = [{ issuer: cfg.issuer, tenant: cfg.tenant, audience: cfg.audience, jwks: JSON.parse(readFileSync(files.jwks, 'utf8')) }];
  const auditKey = process.env.ARCHINTEL_AUDIT_KEY;
  if (token !== undefined) await authenticateAudited(token, trust, Date.now() / 1000, auditKey ?? randomBytes(32).toString('hex'), appendRejection(files.ledger));
  const ledger = await openLedger(files.ledger);
  return { service: createService({ ledger, authority: new FixtureAuthority(cfg), trust, auditKey }), close: () => ledger.close() };
}
