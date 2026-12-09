// `archintel check` (#124): every rule in the target snapshot against the baseline, over the requester's
// authorized view, as SARIF 2.1.0. A failing row whose target is due is an error and fails the run; a row
// that cannot be decided is `review`, never a pass.
import { compare, globRegExp, type GapClass, type GapRow } from '../analysis.ts';
import type { Claim, Corpus } from '../model.ts';
import { scenarioSnapshots } from '../packet.ts';
import { findById, PublicError, sha256 } from '../util.ts';
import { authorized, READ, type WorkflowContext } from './run.ts';

const PASS: GapClass[] = ['retained', 'explicitly-retired'];
const FAIL: GapClass[] = ['changed', 'added-to-target'];
const SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';

/**
 * One rule on the baseline (#128): `holds` when every row it has passes, `aspirational` when the source breaks it
 * (a target, not a fact), `unverifiable` when no row decides it. `due` is false only before its target date.
 */
export interface RuleStatus {
  /** The record's own ID from a `Rule <id> (MUST):` prefix (#127), else the target claim's ID. */
  ruleId: string; rule: string; severity: 'must' | 'should' | 'may';
  /** `waived` (#127): every failure is covered by an accepted waiver that has not passed its review date. */
  status: 'holds' | 'aspirational' | 'unverifiable' | 'waived'; due: boolean; rows: number; evidence: string[];
  /** Repository globs the rule governs (#129): a configuration rule's own glob, else the directory of each code file its rows cite. */
  paths: string[];
  /** Cited source lines, `path#Lstart-Lend`. */
  locations: string[];
  /** The decision record's Consequences section (#153), when the requester can read it: why the rule exists. */
  why?: { text: string; spanHandle: string };
}
export interface CheckResult { sarif: Record<string, unknown>; rules: RuleStatus[]; baseline: string; asOf: string; errors: number; warnings: number; passed: number; review: number; waived: number }
/** A rule's status from the kinds of its rows: any unwaived failure is aspirational; holds needs a pass and nothing undecided. */
export const statusOf = (kinds: Set<string>): RuleStatus['status'] =>
  (kinds.has('fail') ? 'aspirational' : kinds.has('review') ? 'unverifiable' : kinds.has('waived') ? 'waived' : kinds.has('pass') ? 'holds' : 'unverifiable');
/** A scorecard fact per rule (#130): `unknown` is never a pass. */
export const facts = (r: CheckResult) => r.rules.map((x) => ({
  ruleId: x.ruleId, rule: x.rule, status: x.status === 'holds' ? 'pass' : x.status === 'aspirational' ? 'fail' : x.status === 'waived' ? 'waived' : 'unknown', severity: x.severity, due: x.due, evidence: x.evidence, baseline: r.baseline, asOf: r.asOf,
}));

export const check = (ctx: WorkflowContext): Promise<CheckResult> => authorized(ctx, READ, (view) => checkView(ctx, view));

function checkView(ctx: WorkflowContext, view: Corpus): CheckResult {
  const ids = scenarioSnapshots(ctx.ingest, ctx.ingest.corpus);
  const b = ids.baseline && findById(view.snapshots, ids.baseline.id), t = ids.target && findById(view.snapshots, ids.target.id);
  if (!b || !t) throw new PublicError('NOT_FOUND', 'No baseline and target snapshot are available to this requester.');
  const asOf = ctx.ingest.scenario.asOf;
  const byId = new Map(view.claims.map((k) => [k.id, k]));
  // Status and dates come from the declared statement a target claim rests on, as in compare().
  const stated = (k: Claim): Claim => { const p = k.kind === 'declared' ? undefined : byId.get(k.premises[0] ?? ''); return p ? stated(p) : k; };
  const due = (r: GapRow) => r.target.claimIds.map((id) => byId.get(id)).some((k) => k && (!stated(k).validFrom || stated(k).validFrom! <= asOf));

  // The first evidence span of the first claim that has one, through premises for an inferred claim (cycles guarded):
  // a repository file by path and lines, else the source locator.
  const location = (claimIds: string[], seen = new Set<string>()): Record<string, any> | undefined => {
    for (const k of claimIds.map((id) => byId.get(id))) {
      if (!k || seen.has(k.id)) continue;
      seen.add(k.id);
      const span = k.evidence.map((id) => findById(view.spans, id)).find((s) => s);
      const rev = span && findById(view.revisions, span.revisionId), item = rev && findById(view.items, rev.itemId);
      if (!span || !item) { const via = location(k.premises, seen); if (via) return via; continue; }
      const lines = span.selector.lines;
      return {
        physicalLocation: {
          artifactLocation: { uri: item.kind === 'file' ? item.nativeId.slice(item.nativeId.indexOf(':') + 1) : span.sourceLocator.split('#')[0] },
          ...(lines ? { region: { startLine: lines[0], endLine: lines[1] } } : {}),
        },
        properties: { spanHandle: span.id, locator: span.sourceLocator },
      };
    }
    return undefined;
  };

  // The Consequences section of the record a statement is in, from the authorized view's section spans (#153).
  const consequences = (st: Claim): RuleStatus['why'] => {
    const rev = findById(view.spans, st.evidence[0] ?? '')?.revisionId;
    const sec = rev ? view.spans.find((s) => s.revisionId === rev && /^consequences$/i.test(s.selector.heading ?? '') && s.text?.trim()) : undefined;
    return sec ? { text: sec.text!.replace(/^#+[^\n]*\n/, '').trim().replace(/\s+/g, ' '), spanHandle: sec.id } : undefined;
  };

  // Accepted waivers on the view (#127), by the rule ID they name.
  const waivers = view.claims.filter((k) => k.predicate === 'waives' && (k.attrs.approval === 'accepted' || k.attrs.approval === 'approved'));
  const today = asOf.slice(0, 10);
  const rows = compare(view, b, t, asOf);
  const rules = new Map<string, { id: string; text: string; severity: RuleStatus['severity']; kinds: Set<string>; due: boolean; rows: number; evidence: Set<string>; paths: Set<string>; locations: Set<string>; why?: RuleStatus['why'] }>();
  const counts = { errors: 0, warnings: 0, passed: 0, review: 0, waived: 0 };
  const used = new Set<string>();
  const results: Record<string, any>[] = rows.map((r) => {
    const claimId = r.target.claimIds[0]; // the target statement; a baseline-only row has none
    const st = claimId ? stated(byId.get(claimId)!) : undefined;
    const ruleId = st?.attrs.ruleId ?? claimId;
    const severity = (st?.attrs.severity ?? 'must') as RuleStatus['severity'];
    const primary = location(r.baseline.claimIds) ?? location(r.target.claimIds);
    const rule = location(r.target.claimIds);
    let kind = PASS.includes(r.classification) ? 'pass' : FAIL.includes(r.classification) ? 'fail' : 'review';
    const uri = primary?.physicalLocation.artifactLocation.uri as string | undefined;
    const waiver = kind === 'fail' && st?.attrs.ruleId && uri ? waivers.find((w) => w.subject === `rule:${st.attrs.ruleId}` && globRegExp(w.object).test(uri)) : undefined;
    if (waiver) used.add(waiver.id);
    const active = waiver && today <= waiver.attrs.until;
    const level = kind !== 'fail' ? 'none' : severity === 'may' ? 'note' : severity === 'should' || !due(r) ? 'warning' : 'error';
    if (active) { counts.waived++; kind = 'waived'; }
    else if (level === 'error') counts.errors++; else if (level === 'warning' || level === 'note') counts.warnings++; else if (kind === 'pass') counts.passed++; else counts.review++;
    if (claimId) {
      const x = rules.get(ruleId) ?? { id: ruleId, text: r.target.text, severity, kinds: new Set(), due: false, rows: 0, evidence: new Set(), paths: new Set(), locations: new Set(), why: st && consequences(st) };
      x.kinds.add(kind); x.rows++; x.due ||= due(r);
      for (const l of [primary, rule]) if (l) x.evidence.add(l.properties.spanHandle);
      const claim = byId.get(claimId);
      // Layers govern every layer; independent siblings govern everything under their directory (#148).
      const subject = claim?.predicate === 'independent' || claim?.predicate === 'acyclic' ? `${claim.subject.replace(/\/\*$/, '')}/**` : claim?.subject ?? '';
      if (claim?.predicate === 'layers') for (const g of claim.object.split(', ').slice(1)) x.paths.add(g.includes('/') ? g : `/${g}`);
      // shortcut: a component rule is scoped to the directories of the files cited, not the component's mapped paths; widen when entities carry paths.
      const file = primary && primary !== rule && !primary.physicalLocation.artifactLocation.uri.includes(':') ? primary.physicalLocation : undefined;
      // A glob with no slash is root-only in md2 but would match anywhere in Claude Code, so it gets a leading '/'.
      // Any file may add an import that breaks an inbound allowlist, a transitive ban or an entry point, so they govern every path.
      if (claim?.predicate === 'allows-importers' || claim?.predicate === 'forbids-reach' || claim?.predicate === 'entry-point') x.paths.add('**');
      else if (subject.startsWith('path:')) { const g = subject.slice('path:'.length); x.paths.add(g.includes('/') ? g : `/${g}`); }
      else if (file) x.paths.add(file.artifactLocation.uri.includes('/') ? `${file.artifactLocation.uri.slice(0, file.artifactLocation.uri.lastIndexOf('/'))}/**/*` : file.artifactLocation.uri);
      if (file) x.locations.add(`${file.artifactLocation.uri}${file.region ? `#L${file.region.startLine}-L${file.region.endLine}` : ''}`);
      rules.set(ruleId, x);
    }
    const expired = waiver && !active ? `Waiver expired on ${waiver.attrs.until}. ` : '';
    return {
      ...(ruleId ? { ruleId } : {}), kind: kind === 'waived' ? 'fail' : kind, level, message: { text: `${expired}${r.subject}: ${r.verdict}` },
      ...(active ? { suppressions: [{ kind: 'external', status: 'accepted', justification: `${waiver.attrs.reason} (owner ${waiver.attrs.owner}, review by ${waiver.attrs.until})` }] } : {}),
      ...(primary ? { locations: [primary] } : {}),
      ...(rule && rule.properties.spanHandle !== primary?.properties.spanHandle ? { relatedLocations: [{ id: 0, ...rule, message: { text: r.target.text } }] } : {}),
      partialFingerprints: { gapRow: r.id },
      // Stable across runs (#147): the rule and what the row is about, never line numbers or evidence IDs.
      fingerprints: { [FINGERPRINT]: sha256(`${ruleId ?? ''}|${r.subject}`) },
      properties: { classification: r.classification, baseline: r.baseline.text, nextAction: r.nextAction, unknowns: r.unknowns },
    };
  });
  // A waiver that matches no failing result hides the next real one (#150): review it, never pass over it.
  const ruleIds = new Set(view.claims.flatMap((k) => (k.attrs.ruleId ? [k.attrs.ruleId] : [])));
  for (const w of waivers.filter((x) => !used.has(x.id))) {
    const id = w.subject.slice('rule:'.length);
    counts.review++;
    const at = location([w.id]);
    results.push({
      kind: 'review', level: 'none',
      message: { text: ruleIds.has(id) ? `Waiver of ${id} for ${w.object} matches no failing result; remove it, or fix its path.` : `Waiver names rule ${id}, which no decision record states; remove it, or fix its rule ID.` },
      ...(at ? { locations: [at] } : {}), partialFingerprints: { gapRow: w.id }, fingerprints: { [FINGERPRINT]: sha256(`waiver|${id}|${w.object}`) },
      properties: { classification: 'stale-waiver', baseline: '', nextAction: 'Remove the waiver or correct it.', unknowns: [] },
    });
  }
  const statuses: RuleStatus[] = [...rules.values()].map((x) => ({
    ruleId: x.id, rule: x.text, severity: x.severity, status: statusOf(x.kinds),
    due: x.due, rows: x.rows, evidence: [...x.evidence].sort(), paths: [...x.paths].sort(), locations: [...x.locations].sort(), ...(x.why ? { why: x.why } : {}),
  }));
  return {
    ...counts, rules: statuses, baseline: b.id, asOf,
    sarif: {
      $schema: SCHEMA, version: '2.1.0',
      runs: [{
        tool: { driver: { name: 'archintel', informationUri: 'https://github.com/QuintinBotes/architecture-intelligence-agent', rules: statuses.map((x) => ({
          id: x.ruleId, shortDescription: { text: x.rule }, defaultConfiguration: { level: x.severity === 'must' ? 'error' : x.severity === 'should' ? 'warning' : 'note' },
          ...(x.why ? { help: { text: x.why.text, markdown: `**Why (decision record):** ${x.why.text}` } } : {}),
          properties: { baselineStatus: x.status, severity: x.severity, due: x.due, ...(x.why ? { helpSpan: x.why.spanHandle } : {}) },
        })) } },
        // The scope and commit say whose source this was: `local/<repo>` for a single-user run (ADR-012).
        properties: { baseline: b.id, baselineScope: b.scope, baselineLabel: b.label, target: t.id, targetScope: t.scope, asOf, versions: ctx.ingest.versions },
        results,
      }],
    },
  };
}

// v2 (#178): an import rule result is one importing file and target group, no longer one import.
const FINGERPRINT = 'archintel/v2';
type SarifResult = Record<string, any>;

/**
 * Ratchet against a previous run (#147), as ArchUnit's frozen rules and dependency-cruiser's known violations do:
 * each result gets a SARIF `baselineState` by fingerprint (`new`, `unchanged`, or `updated` when its kind or level
 * moved), and each previous result no longer reported is appended as `absent`. `newErrors` counts the error-level
 * results that are not unchanged. A previous run of another baseline or target scope is refused, never matched.
 */
export function ratchet(sarif: Record<string, any>, previous: Record<string, any>): { sarif: Record<string, any>; newErrors: number; counts: Record<'new' | 'unchanged' | 'updated' | 'absent', number> } {
  const run = sarif.runs[0], prev = previous?.runs?.[0];
  if (!prev?.properties || !Array.isArray(prev.results)) throw new PublicError('INVALID_REQUEST', 'The baseline SARIF is not an archintel check run.');
  for (const k of ['baselineScope', 'targetScope'] as const) {
    if (prev.properties[k] !== run.properties[k]) throw new PublicError('INVALID_REQUEST', `The baseline SARIF is from another ${k === 'baselineScope' ? 'source' : 'target'} (${prev.properties[k] ?? 'unknown'}); it was not compared.`);
  }
  if (prev.results.length && !prev.results.some((x: SarifResult) => x.fingerprints?.[FINGERPRINT])) {
    throw new PublicError('INVALID_REQUEST', `The baseline SARIF has no ${FINGERPRINT} fingerprints: an older archintel wrote it. Run check on the baseline again with this version; it was not compared.`);
  }
  const fp = (x: SarifResult) => x.fingerprints?.[FINGERPRINT] as string | undefined;
  const before = new Map((prev.results as SarifResult[]).filter((x) => fp(x) && x.baselineState !== 'absent').map((x) => [fp(x)!, x]));
  const counts = { new: 0, unchanged: 0, updated: 0, absent: 0 };
  const results: SarifResult[] = (run.results as SarifResult[]).map((x) => {
    const p = before.get(fp(x) ?? '');
    const baselineState = !p ? 'new' : p.kind === x.kind && p.level === x.level ? 'unchanged' : 'updated';
    counts[baselineState]++;
    return { ...x, baselineState };
  });
  const now = new Set(results.map(fp));
  const gone = [...before.values()].filter((x) => !now.has(fp(x))).map((x) => ({ ...x, baselineState: 'absent' }));
  counts.absent = gone.length;
  const newErrors = results.filter((x) => x.level === 'error' && !x.suppressions?.length && x.baselineState !== 'unchanged').length;
  return { sarif: { ...sarif, runs: [{ ...run, results: [...results, ...gone], properties: { ...run.properties, comparedTo: { baseline: prev.properties.baseline, asOf: prev.properties.asOf } } }] }, newErrors, counts };
}

const MEANING: Record<RuleStatus['status'], string> = {
  holds: 'Holds on the baseline: the source keeps this rule. Keep it that way.',
  aspirational: 'Aspirational: the baseline source breaks this rule, so it describes a target, not the code as it is. Do not assume the code follows it.',
  unverifiable: 'Unverifiable on the baseline: not every file it covers could be checked. Do not assume the code follows it.',
  waived: 'Waived on the baseline: the source breaks this rule only where an accepted waiver allows it, until the waiver\'s review date. Do not extend the exception.',
};

/**
 * Path-scoped Claude Code rules files (#129), one per rule that governs at least one path: `paths:` frontmatter
 * from the rule's globs, the rule as the decision record states it, its baseline status and the cited lines.
 * A rule with no path is left out, never written without `paths` (that would load it for every file).
 */
export function renderRules(r: CheckResult): Record<string, string> {
  return Object.fromEntries(r.rules.filter((x) => x.paths.length).map((x) => [
    `archintel-${x.ruleId.replace(/[^A-Za-z0-9]+/g, '-').slice(-16).replace(/^-/, '')}.md`,
    ['---', 'paths:', ...x.paths.map((p) => `  - ${JSON.stringify(p)}`), '---', '',
      `# Architecture rule ${x.ruleId.length <= 24 ? `${x.ruleId} ` : ''}(${x.severity.toUpperCase()}, archintel)`, '', `> ${x.rule.replace(/\s+/g, ' ')}`, '',
      MEANING[x.status] + (x.status === 'aspirational' ? (x.due ? ' Its target date has passed.' : ' Its target date is not yet due.') : ''), '',
      ...(x.why ? [`Why, from the decision record: ${x.why.text}`, ''] : []),
      ...(x.locations.length ? ['Cited source:', '', ...x.locations.map((l) => `- \`${l}\``), ''] : []),
      `Checked against baseline \`${r.baseline}\` as of ${r.asOf} by \`archintel check\`. Regenerate with \`archintel check --format rules --out .claude/rules/archintel\`; do not edit by hand.`, ''].join('\n'),
  ]));
}
