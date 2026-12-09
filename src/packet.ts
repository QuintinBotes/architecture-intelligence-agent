// Review packet: built from one authorized view, re-authorized for export right before render.
import { compare, impact, interactionOptions, type GapRow, type OptionSet } from './analysis.ts';
import { allowsAll, authorizedView, sourceRef, type SourceAuthority } from './authz.ts';
import type { Ingest } from './ingest.ts';
import type { Corpus, Principal, Purpose, Snapshot } from './model.ts';
import type { AuditLog } from './policy/audit.ts';
import { PolicyBroker } from './policy/broker.ts';
import { findById, PublicError, sha256, stableStringify } from './util.ts';
import { renderFiles } from './render.ts';
import { countFallback, timed } from './ops/metrics.ts';

export interface PacketRequest {
  ingest: Ingest;
  authority: SourceAuthority;
  principal: Principal;
  audit?: AuditLog;
  constraints?: Record<string, string>;
  hooks?: { beforeFinalCheck?: () => void };
}

export interface Packet {
  schemaVersion: '1';
  concern: string;
  asOf: string;
  principal: string | null; // AuditLog.requesterHandle: keyed, or null without a configured audit key
  policyEpoch: number;
  baseline: { id: string; label: string } | null;
  target: { id: string; label: string } | null;
  abstained: string | null;
  gaps: GapRow[];
  impact: ReturnType<typeof impact>;
  options: OptionSet;
  limitations: string[];
  view: Corpus; // authorized view the packet was computed from
  cited: string[]; // span IDs, every factual statement resolves to these
  versions: Record<string, string>;
}

const PURPOSES: Purpose[] = ['retrieve', 'cite', 'export'];

/** The scenario's pinned baseline and target snapshots in a corpus or authorized view, when present. */
export function scenarioSnapshots(ingest: Ingest, view: Corpus): { baseline: Snapshot | null; target: Snapshot | null } {
  const { scenario } = ingest;
  const findSnap = (pred: (s: Snapshot) => boolean) => view.snapshots.find(pred) ?? null;
  return {
    baseline: findSnap((s) => s.scope === `${scenario.baseline.instance}/${scenario.baseline.repo}` && s.revisionIds.length > 0
      && view.revisions.some((r) => s.revisionIds.includes(r.id) && r.nativeRevision === ingest.baselineCommit)),
    // A Git ADR target (#125) may name its version by the baseline ref.
    target: findSnap((s) => s.state === 'target' && s.scope === `${scenario.target.instance}/${scenario.target.page}`
      && s.label.endsWith(`v${String(scenario.target.version) === scenario.baseline.ref ? ingest.baselineCommit : scenario.target.version}`)),
  };
}

/** Why the scenario's target page, readable in this view, formed no target; null when it is not readable or nothing says why. */
export function targetNotFormed(ingest: Ingest, view: Corpus): string | null {
  const { instance, page, version } = ingest.scenario.target;
  const item = view.items.find((i) => i.instance === instance && i.nativeId === page);
  const rev = item && view.revisions.find((r) => r.itemId === item.id && r.nativeRevision === String(version));
  if (!rev) return null; // denied and absent look the same
  // A page with no Decision section forms a `current` snapshot, never a target (#80).
  if (view.snapshots.some((s) => s.state !== 'target' && s.revisionIds.includes(rev.id))) return 'The target page is not a decision record (no Decision section); no comparison was made.';
  const spans = new Set(view.spans.filter((s) => s.revisionId === rev.id).map((s) => s.id));
  const own = view.claims.filter((k) => k.evidence.some((e) => spans.has(e)));
  const status = own.find((k) => k.predicate === 'status')?.object;
  if (status && status !== 'accepted') return `The target decision is ${status}, not accepted; no comparison was made.`;
  return own.some((k) => k.predicate === 'superseded_by') ? 'The target decision declares itself superseded; no comparison was made.' : null;
}

/** Said instead of an empty gap ledger when a formed target contributes no claim compare() can use (#80). */
export const EMPTY_TARGET = 'The target states nothing this version can compare; no gaps were derived.';

export function buildPacket(req: PacketRequest, view: Corpus): Packet {
  const { scenario, versions } = req.ingest;
  const { baseline, target } = scenarioSnapshots(req.ingest, view);
  // Missing and forbidden look the same: a generic reason, no names. A readable target page may say why it is no target.
  const unavailable = !baseline || !target
    ? (!target && targetNotFormed(req.ingest, view)) || 'Comparable baseline and target evidence is not available to this requester.' : null;
  const gaps = unavailable ? [] : compare(view, baseline!, target!, scenario.asOf);
  // compare() yields no row only when the target has no interaction or configuration rule claim, so an empty ledger is an empty target.
  const abstained = unavailable ?? (gaps.length ? null : EMPTY_TARGET);
  const imp = impact(view, scenario.impactSubject, 2);
  const options = interactionOptions(gaps, req.constraints ?? {});

  const byId = new Map(view.claims.map((k) => [k.id, k]));
  const spansOf = (id: string, seen = new Set<string>()): string[] => {
    const k = byId.get(id);
    if (!k || seen.has(id)) return [];
    seen.add(id);
    return [...k.evidence, ...k.premises.flatMap((p) => spansOf(p, seen))];
  };
  const usedClaims = [...gaps.flatMap((g) => [...g.baseline.claimIds, ...g.target.claimIds]), ...imp.paths.flatMap((p) => p.claimIds)];
  const cited = [...new Set(usedClaims.flatMap((id) => spansOf(id)))].sort();

  // Only limitations about records in this view, so a hidden item's paths or locators never reach the requester (#76).
  const visible = new Set([...view.items, ...view.revisions, ...view.snapshots].map((r) => r.id));
  const limitations = [
    ...req.ingest.limitations.filter((l) => !l.about || visible.has(l.about)).map((l) => l.text),
    'No runtime observation source is connected: deployed behavior and production traffic are unknown.',
    'Deployment manifests are declared intent; no mapping from deployed image to source commit is in visible evidence.',
    'Static evidence is source-only: a code path may be unused, dead or behind configuration.',
    'Generated by deterministic templates; no model was used.',
  ];
  return {
    schemaVersion: '1', concern: scenario.concern, asOf: scenario.asOf, principal: req.audit?.requesterHandle(req.principal) ?? null, policyEpoch: req.authority.epoch,
    baseline: baseline && { id: baseline.id, label: scenario.baseline.label }, target: target && { id: target.id, label: scenario.target.label },
    abstained, gaps, impact: imp, options, limitations: [...new Set(limitations)], view, cited, versions,
  };
}

/** Authorize → build → recheck before render. Recomputes from still-authorized inputs, else fails closed. */
export const reviewPacket = (req: PacketRequest) => timed('review', () => reviewPacketUntimed(req));

async function reviewPacketUntimed(req: PacketRequest): Promise<{ packet: Packet; files: Record<string, string> }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const broker = new PolicyBroker(req.authority, req.audit); // per attempt: a recompute asks the source again
    if (attempt) countFallback('authz_changed');
    const view = await authorizedView(req.ingest.corpus, req.principal, broker, PURPOSES);
    if (!view.revisions.length) throw new PublicError('POLICY_BLOCK', 'No evidence is available to this requester for export.');
    const packet = buildPacket(req, view);
    req.hooks?.beforeFinalCheck?.();
    const citedRevs = new Set([...packet.cited.map((s) => findById(view.spans, s)!.revisionId), ...packet.view.revisions.map((r) => r.id)]);
    if (await allowsAll(broker, req.principal, [...citedRevs].map((rid) => sourceRef(req.ingest.corpus, findById(req.ingest.corpus.revisions, rid)!)), PURPOSES)) return { packet, files: renderFiles(packet) };
  }
  throw new PublicError('UNAVAILABLE', 'Authorization changed repeatedly during the request; nothing was produced.');
}

export const packetDigest = (p: Packet) => sha256(stableStringify({ ...p, view: undefined }));
