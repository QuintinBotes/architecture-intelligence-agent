// compareSnapshots, options under constraints and migration proposals (feature 012, T03/T05/T06).
// All wrap the M1 analysis (compare, interactionOptions) without changing it.
import { claimsIn, compare, interactionOptions, type GapRow, type Option } from '../analysis.ts';
import type { Claim, Corpus } from '../model.ts';
import type { Envelope } from '../retrieval/lexical.ts';
import { hid, PublicError } from '../util.ts';
import { authorized, DRAFT, envelope, inert, nameOf, READ, spanIndex, type WorkflowContext } from './run.ts';

export interface CompareRequest { baselineId: string; targetId: string; scope: string; mappingVersion: string }
export interface ComparisonRow extends GapRow { requiresReview: boolean }
export interface Comparison extends Envelope, CompareRequest {
  deadline: { targetDate: string | null; status: 'not-yet-due' | 'passed' | 'none' };
  rows: ComparisonRow[]; premiseIds: string[]; cited: string[];
}

/** `ambiguous:a|b` names the reviewed entities an ambiguous alias may mean. */
const expand = (e: string) => (e.startsWith('ambiguous:') ? e.slice('ambiguous:'.length).split('|') : [e]);
const SCOPE_MISMATCH = () => new PublicError('SCOPE_MISMATCH', 'The requested scope is not present in both snapshots; they were not compared.');

function resolveScope(view: Corpus, scope: string): string {
  const ids = view.entities.some((e) => e.id === scope) ? [scope] : view.entities.filter((e) => e.name.toLowerCase() === scope.toLowerCase()).map((e) => e.id);
  if (ids.length > 1 || ids[0]?.startsWith('ambiguous:')) throw new PublicError('AMBIGUOUS_MAPPING', 'The requested scope matches more than one entity; resolve the mapping and name it by ID.');
  if (!ids.length) throw SCOPE_MISMATCH();
  return ids[0];
}

function compareView(ctx: WorkflowContext, view: Corpus, req: CompareRequest): Comparison {
  const snap = (id: string) => {
    const s = view.snapshots.find((x) => x.id === id);
    if (!s) throw new PublicError('NOT_FOUND', 'The requested snapshot is not available to this requester.');
    return s;
  };
  const b = snap(req.baselineId), t = snap(req.targetId);
  if (req.mappingVersion !== ctx.ingest.versions.mappings) {
    throw new PublicError('AMBIGUOUS_MAPPING', 'The evidence was resolved under a different mapping version than requested; it was not compared.');
  }
  const scope = resolveScope(view, req.scope);
  const B = claimsIn(view, b), T = claimsIn(view, t);
  const mentions = (ks: Claim[]) => new Set(ks.flatMap((k) => [k.subject, k.object]).flatMap((e) => [e, ...expand(e)]));
  if (!mentions(B).has(scope) || !mentions(T).has(scope)) throw SCOPE_MISMATCH();
  // Coverage is relative to the requester: only visible revisions are judged, so no hidden count shows.
  const revs = new Set([...b.revisionIds, ...t.revisionIds]);
  if (b.redactedSinceCapture || t.redactedSinceCapture || view.revisions.some((r) => revs.has(r.id) && r.coverage !== 'supported')) {
    throw new PublicError('PARTIAL', 'A snapshot has partial coverage; comparing would treat unread content as absent.');
  }

  const asOf = ctx.ingest.scenario.asOf;
  const byId = new Map(view.claims.map((k) => [k.id, k]));
  const rows = compare(view, b, t, asOf);
  const ends = (r: GapRow) => [...r.baseline.claimIds, ...r.target.claimIds].map((id) => byId.get(id)!).find((k) => k.predicate === 'interacts');
  const overlap = (x: string, y: string) => expand(x).some((e) => expand(y).includes(e));
  const sides = (rs: GapRow[], side: 'baseline' | 'target') => {
    const has = rs.filter((r) => r[side].claimIds.length);
    return { text: has.map((r) => r[side].text).join(' ') || rs[0][side].text, claimIds: [...new Set(has.flatMap((r) => r[side].claimIds))].sort() };
  };
  // Rows an ambiguous alias may join are one disputed row: no omission, addition or change is inferred.
  const groups = new Map<GapRow, GapRow[]>();
  for (const r of rows) {
    const e = ends(r);
    if (!e || groups.has(r) || ![e.subject, e.object].some((x) => x.startsWith('ambiguous:'))) continue;
    const group = rows.filter((o) => { const f = ends(o); return !groups.has(o) && !!f && overlap(e.subject, f.subject) && overlap(e.object, f.object); });
    if (group.length > 1) group.forEach((g) => groups.set(g, group));
  }
  const fam = (s: string | undefined) => (s ?? '').split('-')[0];
  const out: ComparisonRow[] = [];
  for (const r of rows) {
    const group = groups.get(r);
    if (group) {
      if (group[0] !== r) continue;
      out.push({
        id: hid('gap', ...group.map((g) => g.id), 'ambiguous'), subject: group.map((g) => g.subject).join(' / '), classification: 'disputed',
        baseline: sides(group, 'baseline'), target: sides(group, 'target'),
        verdict: 'Requires review: a name here matches more than one reviewed mapping, so the entities are not assumed to be the same. Both sides are kept; no change, omission or retirement is inferred.',
        nextAction: 'Ask the mapping owner to resolve the ambiguous name, then compare again.',
        unknowns: ['Which reviewed entity the ambiguous name refers to', ...group[0].unknowns], requiresReview: true,
      });
      continue;
    }
    const styles = new Set(r.target.claimIds.map((id) => byId.get(id)!).filter((k) => k.predicate === 'interacts').map((k) => fam(k.attrs.style)));
    out.push(styles.size > 1
      ? { ...r, classification: 'disputed', requiresReview: true,
        verdict: 'Requires review: the target states more than one interaction style for this pair. Both statements are kept; neither is chosen.',
        nextAction: 'Ask the target owner which statement is intended.' }
      : { ...r, requiresReview: false });
  }

  const tDecl = T.filter((k) => k.kind === 'declared');
  const due = tDecl.find((k) => k.validFrom)?.validFrom ?? null;
  const premiseIds = new Set<string>();
  const walk = (id: string) => { if (premiseIds.has(id) || !byId.has(id)) return; premiseIds.add(id); byId.get(id)!.premises.forEach(walk); };
  out.forEach((r) => [...r.baseline.claimIds, ...r.target.claimIds].forEach(walk));
  const cited = spanIndex(view)([...premiseIds]);
  return {
    ...envelope(ctx, 'compareSnapshots', req, out.length ? 'supported' : 'unsupported'), ...req, scope,
    deadline: { targetDate: tDecl.find((k) => k.attrs.targetDate)?.attrs.targetDate ?? null, status: !due ? 'none' : due > asOf ? 'not-yet-due' : 'passed' },
    rows: out, premiseIds: [...premiseIds].sort(), cited,
  };
}

export const compareSnapshots = (ctx: WorkflowContext, req: CompareRequest): Comparison => authorized(ctx, READ, (view) => compareView(ctx, view, req));

// ---- Options under constraints (T05, R5) ----

export interface Constraints {
  lossTolerance?: 'zero' | 'bounded';
  latencyBudget?: 'can-wait-for-dependency' | 'cannot-wait-for-dependency';
  teamCapacity?: 'can-operate-broker' | 'cannot-operate-broker';
}
const ALLOWED: Record<keyof Constraints, string[]> = {
  lossTolerance: ['zero', 'bounded'],
  latencyBudget: ['can-wait-for-dependency', 'cannot-wait-for-dependency'],
  teamCapacity: ['can-operate-broker', 'cannot-operate-broker'],
};
const KEYS = Object.keys(ALLOWED) as (keyof Constraints)[];

export interface AssessedOption extends Option { fit: 'meets' | 'excluded' | 'unknown'; reasons: string[]; assumptions: string[] }
export interface Options extends Envelope {
  constraints: Constraints; missingConstraints: (keyof Constraints)[]; options: AssessedOption[];
  preferred: string | null; recommendation: string; experiment: string[]; cited: string[];
}

/**
 * Wraps interactionOptions (unchanged, so the M1 packet is too): each option is assessed against
 * the supplied constraints. Nothing is preferred until all are supplied; no number is produced.
 */
export function compareOptions(ctx: WorkflowContext, req: CompareRequest & { constraints: Constraints }): Options {
  const c = req.constraints;
  for (const [k, v] of Object.entries(c)) {
    if (v !== undefined && !ALLOWED[k as keyof Constraints]?.includes(v)) throw new PublicError('BAD_REQUEST', `Unknown constraint or value: ${k}.`);
  }
  return authorized(ctx, READ, (view) => {
    const cmp = compareView(ctx, view, req);
    const base = interactionOptions(cmp.rows, {});
    const g = cmp.rows.find((r) => r.classification === 'changed' && r.interaction);
    const missing = KEYS.filter((k) => !c[k]);
    const env = envelope(ctx, 'compareOptions', { ...req, constraints: c }, g ? 'supported' : 'unsupported');
    if (!g) return { ...env, constraints: c, missingConstraints: missing, options: [], preferred: null, recommendation: base.recommendation, experiment: [], cited: [] };
    const { from, to, via } = g.interaction!;
    const ASSUME: Record<string, string[]> = {
      'opt-no-change': [`Decision owners accept that a ${to} outage still affects ${from}; the target was written to change that.`],
      'opt-bounded-sync': [`${to} answers within the ${from} latency budget under normal load; this is unmeasured in visible evidence.`, `A degraded ${from} path is acceptable to the business.`],
      'opt-queue-outbox': [`${to} can consume idempotently.`, 'An owned broker with on-call exists or can be staffed.'],
    };
    const options = base.options.map((o): AssessedOption => {
      const broker = o.id === 'opt-queue-outbox', waits = !broker;
      const reasons: string[] = [];
      let excluded = false;
      if (c.teamCapacity === 'cannot-operate-broker' && broker) { excluded = true; reasons.push('Requires operating a broker; the team states it cannot.'); }
      if (c.latencyBudget === 'cannot-wait-for-dependency' && waits) { excluded = true; reasons.push(`Keeps ${from} waiting on ${to}; the latency budget does not allow that.`); }
      if (c.lossTolerance === 'zero' && broker) reasons.push('Zero loss tolerance: the outbox and idempotent consumption are required, not optional.');
      if (c.lossTolerance === 'bounded' && broker) reasons.push('Bounded loss tolerance: the loss and duplication budget must be approved before rollout.');
      // No-change is judged by whether its risk is accepted, which these constraints do not say.
      const fit = excluded ? 'excluded' : missing.length || o.id === 'opt-no-change' ? 'unknown' : 'meets';
      if (fit === 'unknown' && !missing.length) reasons.push('The supplied constraints do not decide this option; the decision owners do.');
      return { ...o, fit, reasons, assumptions: ASSUME[o.id] ?? ['The stated prerequisites hold.'] };
    });
    const meets = options.filter((o) => o.fit === 'meets');
    const preferred = missing.length ? null : meets[0]?.id ?? null; // options are listed simplest first
    const given = KEYS.filter((k) => c[k]).map((k) => `${k} ${c[k]}`).join(', ');
    const recommendation = missing.length
      ? `Conditional: supply ${missing.join(', ')} before any option is preferred; until then each option below is unassessed against them.`
      : preferred
        ? `Conditional on ${given}: prefer "${meets[0].name}" if the experiment confirms its assumptions${meets.length > 1 ? `; ${meets.slice(1).map((o) => `"${o.name}"`).join(', ')} also meets them, and reviewers weigh the trade-offs` : ''}. This tool does not decide.`
        : `Conditional on ${given}: no option meets all of them (${options.filter((o) => o.fit === 'excluded').flatMap((o) => o.reasons.slice(0, 1)).join(' ')}). Revisit the constraints with the decision owners; nothing is preferred.`;
    const experiment = preferred === 'opt-bounded-sync'
      ? [`Fault-inject ${to} latency and outage in the team's own test environment; if ${from} stays within its latency budget on the fallback path the option holds, otherwise it is ruled out.`]
      : preferred === 'opt-queue-outbox'
        ? [`Replay duplicate and delayed ${via ?? 'event'} deliveries in the team's own release process; if ${to} settles twice or the backlog does not recover within the agreed objective, the option is ruled out.`]
        : [`From an approved runtime sample, measure ${to} latency as seen by ${from} and the ${from} failures caused by ${to}; the result separates no change from the synchronous and asynchronous options.`];
    return { ...env, constraints: c, missingConstraints: missing, options, preferred, recommendation, experiment, cited: spanIndex(view)([...g.baseline.claimIds, ...g.target.claimIds]) };
  });
}

// ---- Migration proposal (US3, T06): four phases, all Proposed ----

export interface Proposal extends Envelope {
  status: 'proposed';
  phases: { name: string; status: 'proposed'; steps: { text: string; evidence: string[] }[] }[];
  cited: string[]; files: Record<string, string>;
}

export function migrationProposal(ctx: WorkflowContext, req: CompareRequest): Proposal {
  return authorized(ctx, DRAFT, (view) => {
    const cmp = compareView(ctx, view, req);
    const spans = spanIndex(view);
    const step = (r: ComparisonRow, text: string) => ({ text: `${r.subject}: ${text}`, evidence: spans([...r.baseline.claimIds, ...r.target.claimIds]) });
    const is = (...cls: string[]) => cmp.rows.filter((r) => cls.includes(r.classification));
    const phase = (name: string, steps: { text: string; evidence: string[] }[]) =>
      ({ name, status: 'proposed' as const, steps: steps.length ? steps : [{ text: 'Nothing in visible evidence calls for a step here; confirm with the reviewers.', evidence: [] }] });
    const phases = [
      phase('Evidence collection', cmp.rows.map((r) => step(r, r.nextAction))),
      phase('Contract and ownership agreement', [
        ...is('open-question').map((r) => step(r, 'agree a named owner before any change.')),
        ...is('changed', 'disputed', 'added-to-target').map((r) => step(r, `agree the target contract and interaction style with both owners${r.requiresReview ? ', after the review this row requires' : ''}.`)),
      ]),
      phase('Controlled migration', is('changed', 'added-to-target').map((r) => step(r, 'migrate behind a compatibility boundary one path at a time, with rollback criteria agreed beforehand; choose the approach with the options workflow.'))),
      phase('Retirement decision', is('changed', 'unresolved-omission', 'explicitly-retired').map((r) => step(r, 'decide whether to retire the baseline behavior only after runtime evidence shows no remaining consumers; keep it until then.'))),
    ];
    const cited = [...new Set(phases.flatMap((p) => p.steps.flatMap((s) => s.evidence)))].sort();
    const label = (id: string) => inert(view.snapshots.find((s) => s.id === id)!.label);
    const md = [
      '---', 'status: proposed', `date: ${ctx.ingest.scenario.asOf.slice(0, 10)}`, '---', '',
      `# Migration proposal: ${inert(nameOf(view, cmp.scope))}`, '',
      '> Status: **Proposed.** Generated from authorized evidence by deterministic templates. It decides nothing and changes nothing outside this file.', '',
      `- Baseline: ${label(cmp.baselineId)}`, `- Target: ${label(cmp.targetId)}`,
      `- Target date: ${cmp.deadline.targetDate ? `${inert(cmp.deadline.targetDate)} (${cmp.deadline.status})` : 'none in visible evidence'}`, '',
      ...phases.flatMap((p, i) => [`## ${i + 1}. ${p.name} (Proposed)`, '', ...p.steps.map((s) => `- ${inert(s.text)}${s.evidence.length ? ' ' + s.evidence.map((e) => `[${e}]`).join('') : ''}`), '']),
      '## Evidence', '', 'Handles resolve with `archintel workflow cite --handle <handle> --purpose cite`.', '',
      ...cited.map((sid) => {
        const s = view.spans.find((x) => x.id === sid)!, r = view.revisions.find((x) => x.id === s.revisionId)!, it = view.items.find((x) => x.id === r.itemId)!;
        return `- [${sid}] ${inert(it.instance)} ${inert(it.nativeId)} @ ${inert(r.nativeRevision)}${s.selector.heading ? ` section ${inert(s.selector.heading)}` : ''}, quote ${s.quoteDigest}`;
      }), '',
    ].join('\n');
    return { ...envelope(ctx, 'migrationProposal', req, cited.length ? 'supported' : 'unsupported'), status: 'proposed', phases, cited, files: { 'migration-proposal.md': md } };
  });
}
