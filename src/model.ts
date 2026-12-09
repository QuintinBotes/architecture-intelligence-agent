// Logical records from docs/data-and-api-contracts.md. IDs are tenant-scoped opaque strings.

export type Purpose = 'retrieve' | 'cite' | 'send-to-approved-model' | 'export';
export type Decision = 'allow' | 'deny' | 'unknown';
export type ClaimKind = 'observed' | 'declared' | 'inferred' | 'proposed';
export type ClaimState = 'current' | 'target' | 'transition';
export type Coverage = 'supported' | 'partial' | 'unsupported' | 'unavailable';

export interface Principal {
  tenant: string;
  issuer: string;
  subject: string; // immutable subject, never an email
}

export interface SourceItem {
  id: string;
  instance: string;
  nativeId: string;
  kind: string; // file | page | ...
  parents: string[];
  lifecycle: 'active' | 'deleted' | 'hidden';
  currentRevision: string | null;
}

export interface Revision {
  id: string;
  itemId: string;
  nativeRevision: string;
  capturedAt: string;
  authoredAt: string | null;
  mediaType: string;
  bodyDigest: string;
  parserVersion: string;
  classification: 'public' | 'internal' | 'restricted';
  sourceLocator: string;
  coverage: Coverage;
  title: string | null; // display title; visible only with the revision
}

export interface Selector {
  lines?: [number, number];
  bytes?: [number, number];
  heading?: string;
  occurrence?: number;
  pointer?: string; // JSON pointer / YAML path for structured documents
}

export interface Span {
  id: string;
  revisionId: string;
  selector: Selector;
  quoteDigest: string;
  sourceLocator: string;
  text?: string; // searchable text of a wiki section span, HTML comments blanked (#84); purged with the span
}

export interface Claim {
  id: string;
  kind: ClaimKind;
  subject: string; // entity ID
  predicate: string;
  object: string; // entity ID or literal
  state: ClaimState;
  env: string; // source-only | production | staging | ...
  validFrom: string | null; // world time
  validTo: string | null;
  evidence: string[]; // span IDs
  premises: string[]; // claim IDs
  limitations: string[];
  attrs: Record<string, string>;
  createdBy: string; // extractor or rule id@version
}

export interface Entity {
  id: string; // e.g. component:checkout
  type: string;
  name: string;
}

export interface Snapshot {
  id: string;
  scope: string;
  state: ClaimState;
  effectiveAt: string;
  revisionIds: string[];
  label: string;
  /** Set when a security deletion removed a revision after capture; says nothing about what. */
  redactedSinceCapture?: boolean;
}

/** Everything the ledger knows; queries take an authorized subset of it. */
export interface Corpus {
  items: SourceItem[];
  revisions: Revision[];
  spans: Span[];
  claims: Claim[];
  entities: Entity[];
  snapshots: Snapshot[];
}

// Shared with the ledger, which stores them (ADR-013 L-3: the ledger imports only the model, util and purge).
/** Audit (src/policy/audit.ts). Where token rejections go: no tenant is known yet. Not a valid tenant name, so no tenant can be configured as it. */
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

/** Ingest (src/ingest.ts). */
export interface Scenario {
  asOf: string; concern: string;
  baseline: { label: string; instance: string; repo: string; ref: string; env: string };
  /** A wiki page version, or (#125) Git ADRs: `instance` the baseline's, `page` `<repo>:<directory>`, `version` the baseline ref or a commit. */
  target: { label: string; instance: string; page: string; version: number | string };
  impactSubject: string;
}
export interface Limitation { text: string; about?: string }
export interface IngestResult {
  corpus: Corpus;
  versions: Record<string, string>;
  limitations: Limitation[];
}
/** An ingest bound to the scenario a packet answers. */
export interface Ingest extends IngestResult { scenario: Scenario; baselineCommit: string }
