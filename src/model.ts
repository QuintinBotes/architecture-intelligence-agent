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
