// Typed service (feature 015): the gated operations of docs/data-and-api-contracts.md, and the only
// thing the HTTP and MCP adapters call. Every operation takes the caller's bearer token and verifies
// it first, so no adapter can pass an unverified principal and the tenant comes from the issuer.
// Inputs are checked against closed field lists: unknown fields (a `principal`, a `tenant`) are refused.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorizedView, FixtureAuthority, type AuthorityConfig, type SourceAuthority } from './authz.ts';
import type { Ingest } from './ingest.ts';
import { loadIngest, openLedger, type Ledger } from './ledger/port.ts';
import type { Coverage, Principal, Purpose, Revision } from './model.ts';
import { reviewPacket, type Packet, type PacketRequest } from './packet.ts';
import { AuditLog, SYSTEM_PARTITION, type AuditEvent } from './policy/audit.ts';
import { PolicyBroker } from './policy/broker.ts';
import { authenticateAudited, type IssuerTrust } from './policy/identity.ts';
import { impactPaths, type PathsRequest, type PathsResult } from './retrieval/edges.ts';
import { queryEvidence, requestId, type Envelope, type EvidenceRequest, type EvidenceResult } from './retrieval/lexical.ts';
import { findById, PublicError } from './util.ts';
import { globRegExp } from './analysis.ts';
import { check, type RuleStatus } from './workflows/check.ts';
import { compareSnapshots, type Comparison } from './workflows/compare.ts';
import { resolveCitation, type Citation, type WorkflowContext } from './workflows/run.ts';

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
    description: 'Typed gap rows for one scope between two visible snapshots (baseline and target); mappingVersion defaults to the current one.',
    fields: { baselineId: { type: 'string', required: true }, targetId: { type: 'string', required: true }, scope: { type: 'string', required: true }, mappingVersion: { type: 'string' } },
  },
  draftPacket: {
    description: 'The review packet (gaps, impact, options, proposed ADR) as local files for a human to review. Writes nothing.',
    fields: { constraints: { type: 'object' } },
  },
  checkRules: {
    description: 'The rules the caller may see, each with its baseline status (holds, aspirational, unverifiable, waived), due flag and evidence handles; with path, only the rules governing that repository path.',
    fields: { path: { type: 'string' } },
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
const MUST: Record<Field['type'], string> = {
  string: `a string of at most ${MAX_TEXT} characters`,
  integer: 'an integer',
  'string[]': `a list of at most ${MAX_ITEMS} strings of at most ${MAX_TEXT} characters`,
  object: `an object of at most ${MAX_ITEMS} string values of at most ${MAX_TEXT} characters`,
};
/** The first problem with the input: names the caller's field and the schema, never a value. */
function problem(op: Operation, input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'the body must be a JSON object';
  const f = fieldsOf(op);
  const unknown = Object.keys(input).find((k) => !Object.hasOwn(f, k));
  if (unknown !== undefined) return `unknown field ${JSON.stringify(unknown.slice(0, 64))}`; // the key is the caller's own: cap and quote it
  for (const [k, x] of Object.entries(f)) {
    const v = (input as Record<string, unknown>)[k];
    if (v === undefined) { if (x.required) return `field "${k}" is required`; continue; }
    if (x.enum && !x.enum.includes(v as string)) return `field "${k}" must be one of ${x.enum.join(', ')}`;
    if (!CHECK[x.type](v)) return `field "${k}" must be ${MUST[x.type]}`;
  }
}
function validate(op: Operation, input: unknown) {
  const why = problem(op, input);
  if (why) throw new PublicError('BAD_REQUEST', `The request is not valid: ${why}.`);
}

export interface CompareRequest { baselineId: string; targetId: string; scope: string; mappingVersion?: string }
export type CompareResult = Comparison;
export interface DraftRequest { constraints?: Record<string, string> }
export interface DraftResult extends Envelope {
  reviewRequired: true; abstained: string | null; policyEpoch: number;
  baseline: Packet['baseline']; target: Packet['target']; cited: string[]; files: Record<string, string>;
}
export interface CitationRequest { opaqueHandle: string; purpose: 'retrieve' | 'cite' | 'export' }
export interface RulesRequest { path?: string }
export type RulesResult = Envelope & { baseline: string; rules: RuleStatus[] };
export type CitationResult = Envelope & Citation;

/** Each operation: (bearer token, request) → response envelope, or a PublicError. */
export interface Service {
  queryEvidence(token: string, req: EvidenceRequest): Promise<EvidenceResult>;
  impactPaths(token: string, req: PathsRequest): Promise<PathsResult>;
  compareSnapshots(token: string, req: CompareRequest): Promise<CompareResult>;
  draftPacket(token: string, req: DraftRequest): Promise<DraftResult>;
  resolveCitation(token: string, req: CitationRequest): Promise<CitationResult>;
  checkRules(token: string, req: RulesRequest): Promise<RulesResult>;
}

export interface ServiceDeps {
  ledger: Ledger;
  authority: SourceAuthority;
  trust: IssuerTrust[];
  auditKey?: string; // deployment secret for audit handles; random (unlinkable across runs) when absent
  hooks?: PacketRequest['hooks']; // tests only
  tombstoneLog?: string; // external tombstone log: a ledger lagging it serves nothing (feature 004)
}

interface Ctx { principal: Principal; ingest: Ingest; audit: AuditLog; broker: PolicyBroker; asOf: string }

const coverageOf = (revs: Revision[]): Coverage =>
  !revs.length ? 'unsupported' : revs.some((r) => r.coverage !== 'supported') ? 'partial' : 'supported';

export function createService(deps: ServiceDeps): Service {
  const key = deps.auditKey ?? randomBytes(32).toString('hex');
  const gated = <Req, Res>(op: Operation, body: (c: Ctx, req: Req) => Res | Promise<Res>) => async (token: string, req: Req): Promise<Res> => {
    // Before input or tenant data is touched; a rejection is recorded only in the tenant-less partition.
    const principal = await authenticateAudited(token, deps.trust, Date.now() / 1000, key, (events) => deps.ledger.appendAudit(SYSTEM_PARTITION, events));
    const audit = new AuditLog(key, principal.tenant, randomUUID(), undefined, deps.auditKey !== undefined);
    const started = performance.now();
    let errorClass: string | undefined, versions: Record<string, string> | undefined;
    try {
      validate(op, req);
      const ingest = await loadIngest(deps.ledger, principal.tenant, undefined, deps.tombstoneLog);
      versions = ingest.versions;
      return await body({ principal, ingest, audit, broker: new PolicyBroker(deps.authority, audit), asOf: ingest.scenario.asOf }, req);
    } catch (e) {
      errorClass = e instanceof PublicError ? e.code : 'INTERNAL';
      throw e;
    } finally {
      audit.record({ operation: op, principal, gate: errorClass ? 'fail' : 'pass', errorClass, ms: Math.round(performance.now() - started), versions });
      await deps.ledger.appendAudit(principal.tenant, audit.events);
    }
  };
  const view = (c: Ctx, purposes: Purpose[]) => authorizedView(c.ingest.corpus, c.principal, c.broker, purposes);
  const wf = (c: Ctx): WorkflowContext => ({ ingest: c.ingest, authority: deps.authority, principal: c.principal, audit: c.audit, hooks: deps.hooks });

  return {
    queryEvidence: gated('queryEvidence', async (c, req: EvidenceRequest) => queryEvidence(await view(c, ['retrieve']), req, c)),
    impactPaths: gated('impactPaths', async (c, req: PathsRequest) => impactPaths(await view(c, ['retrieve']), req, c)),

    // Feature 012 workflows: the same typed errors and view recheck as `archintel workflow compare|cite`.
    compareSnapshots: gated('compareSnapshots', (c, req: CompareRequest): Promise<CompareResult> =>
      compareSnapshots(wf(c), { ...req, mappingVersion: req.mappingVersion ?? c.ingest.versions.mappings })),

    draftPacket: gated('draftPacket', async (c, req: DraftRequest): Promise<DraftResult> => {
      // The same authorize → build → recheck-before-render loop as `archintel review`.
      const { packet, files } = await reviewPacket({ ingest: c.ingest, authority: deps.authority, principal: c.principal, audit: c.audit, constraints: req.constraints, hooks: deps.hooks });
      const coverage = packet.abstained ? 'unsupported' : coverageOf(packet.view.revisions);
      return {
        schemaVersion: '1', requestId: requestId(c, 'draftPacket', req.constraints ?? null), asOf: c.asOf, coverage, partial: coverage === 'partial',
        reviewRequired: true, abstained: packet.abstained, policyEpoch: packet.policyEpoch, baseline: packet.baseline, target: packet.target, cited: packet.cited, files,
      };
    }),

    // #152: what `archintel check` says per rule, for an agent about to edit a file; the same authorized view.
    checkRules: gated('checkRules', async (c, req: RulesRequest): Promise<RulesResult> => {
      const r = await check(wf(c));
      // A rules-file glob with a leading '/' is root-anchored; without a slash it is root-only in md2 too.
      const governs = (x: RuleStatus) => !req.path || x.paths.some((g) => globRegExp(g.replace(/^\//, '')).test(req.path!.replace(/^\.?\//, '')));
      const rules = r.rules.filter(governs);
      const coverage: Coverage = rules.some((x) => x.status === 'unverifiable') ? 'partial' : 'supported';
      return { schemaVersion: '1', requestId: requestId(c, 'checkRules', req.path ?? null), asOf: c.asOf, coverage, partial: coverage === 'partial', baseline: r.baseline, rules };
    }),

    resolveCitation: gated('resolveCitation', async (c, req: CitationRequest): Promise<CitationResult> => {
      const cite = await resolveCitation(wf(c), req);
      const coverage = findById(c.ingest.corpus.revisions, findById(c.ingest.corpus.spans, cite.spanHandle)!.revisionId)!.coverage;
      return { schemaVersion: '1', requestId: requestId(c, 'resolveCitation', cite.spanHandle, req.purpose), asOf: c.asOf, coverage, partial: coverage === 'partial', ...cite };
    }),
  };
}

/** A rejected token's audit sink before the ledger is open: opened for that one tenant-less append only. */
export const appendRejection = (ledgerUrl: string) => async (events: AuditEvent[]) => {
  const ledger = await openLedger(ledgerUrl);
  try { await ledger.appendAudit(SYSTEM_PARTITION, events); } finally { await ledger.close(); }
};

/** The service as `archintel serve` / `mcp` run it: files on disk, token (if given) verified before the ledger opens. */
export async function openService(files: { ledger: string; authority: string; jwks: string; tombstones?: string }, token?: string) {
  const cfg = JSON.parse(readFileSync(files.authority, 'utf8')) as AuthorityConfig;
  const trust: IssuerTrust[] = [{ issuer: cfg.issuer, tenant: cfg.tenant, audience: cfg.audience, jwks: JSON.parse(readFileSync(files.jwks, 'utf8')) }];
  const auditKey = process.env.ARCHINTEL_AUDIT_KEY;
  if (token !== undefined) await authenticateAudited(token, trust, Date.now() / 1000, auditKey ?? randomBytes(32).toString('hex'), appendRejection(files.ledger));
  const ledger = await openLedger(files.ledger);
  return { service: createService({ ledger, authority: new FixtureAuthority(cfg), trust, auditKey, tombstoneLog: files.tombstones }), close: () => ledger.close() };
}
