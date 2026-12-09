// `archintel check` (#124): every rule in the target snapshot against the baseline, over the requester's
// authorized view, as SARIF 2.1.0. A failing row whose target is due is an error and fails the run; a row
// that cannot be decided is `review`, never a pass.
import { compare, type GapClass, type GapRow } from '../analysis.ts';
import type { Claim, Corpus } from '../model.ts';
import { scenarioSnapshots } from '../packet.ts';
import { findById, PublicError } from '../util.ts';
import { authorized, READ, type WorkflowContext } from './run.ts';

const PASS: GapClass[] = ['retained', 'explicitly-retired'];
const FAIL: GapClass[] = ['changed', 'added-to-target'];
const SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';

export interface CheckResult { sarif: Record<string, unknown>; errors: number; warnings: number; passed: number; review: number }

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

  const rows = compare(view, b, t, asOf);
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  const counts = { errors: 0, warnings: 0, passed: 0, review: 0 };
  const results = rows.map((r) => {
    const ruleId = r.target.claimIds[0] ?? r.id; // the target statement; a baseline-only row has none
    if (!rules.has(ruleId)) rules.set(ruleId, { id: ruleId, shortDescription: { text: r.target.text } });
    const kind = PASS.includes(r.classification) ? 'pass' : FAIL.includes(r.classification) ? 'fail' : 'review';
    const level = kind !== 'fail' ? 'none' : due(r) ? 'error' : 'warning';
    if (level === 'error') counts.errors++; else if (level === 'warning') counts.warnings++; else if (kind === 'pass') counts.passed++; else counts.review++;
    const primary = location(r.baseline.claimIds) ?? location(r.target.claimIds);
    const rule = location(r.target.claimIds);
    return {
      ruleId, kind, level, message: { text: `${r.subject}: ${r.verdict}` },
      ...(primary ? { locations: [primary] } : {}),
      ...(rule && rule.properties.spanHandle !== primary?.properties.spanHandle ? { relatedLocations: [{ id: 0, ...rule, message: { text: r.target.text } }] } : {}),
      partialFingerprints: { gapRow: r.id },
      properties: { classification: r.classification, baseline: r.baseline.text, nextAction: r.nextAction, unknowns: r.unknowns },
    };
  });
  return {
    ...counts,
    sarif: {
      $schema: SCHEMA, version: '2.1.0',
      runs: [{
        tool: { driver: { name: 'archintel', informationUri: 'https://github.com/QuintinBotes/architecture-intelligence-agent', rules: [...rules.values()] } },
        properties: { baseline: b.id, target: t.id, asOf, versions: ctx.ingest.versions },
        results,
      }],
    },
  };
}
