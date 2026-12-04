// CLI dispatch for `archintel workflow <sub>`: arguments to typed requests. Snapshot and mapping
// defaults come from the operator's run record, never from the requester's view.
import type { Purpose } from '../model.ts';
import { scenarioSnapshots } from '../packet.ts';
import { compareOptions, compareSnapshots, migrationProposal, type CompareRequest, type Constraints } from './compare.ts';
import { ask, historyAsOf, impactOf, resolveCitation, type WorkflowContext } from './run.ts';
import { c4Views } from './views.ts';

export const WORKFLOW_ARGS = ['question', 'baseline', 'target', 'scope', 'mapping-version', 'entity', 'as-of', 'handle', 'purpose', 'loss-tolerance', 'latency-budget', 'team-capacity'];

/** The typed result, or null when required arguments are missing. */
export async function runWorkflow(sub: string | undefined, a: Record<string, string | undefined>, ctx: WorkflowContext): Promise<object | null> {
  const { baseline, target } = scenarioSnapshots(ctx.ingest, ctx.ingest.corpus);
  const cmp = (): CompareRequest => ({
    baselineId: a.baseline ?? baseline?.id ?? '', targetId: a.target ?? target?.id ?? '', scope: a.scope!, mappingVersion: a['mapping-version'] ?? ctx.ingest.versions.mappings,
  });
  const constraints = Object.fromEntries(Object.entries({ lossTolerance: a['loss-tolerance'], latencyBudget: a['latency-budget'], teamCapacity: a['team-capacity'] }).filter(([, v]) => v)) as Constraints;
  switch (sub) {
    case 'ask': return a.question ? ask(ctx, { question: a.question }) : null;
    case 'compare': return a.scope ? compareSnapshots(ctx, cmp()) : null;
    case 'impact': return a.entity ? impactOf(ctx, { entityId: a.entity }) : null;
    case 'options': return a.scope ? compareOptions(ctx, { ...cmp(), constraints }) : null;
    case 'history': return a['as-of'] ? historyAsOf(ctx, { asOf: a['as-of'] }) : null;
    case 'migrate': return a.scope ? migrationProposal(ctx, cmp()) : null;
    case 'views': return a.scope ? c4Views(ctx, { scope: a.scope }) : null;
    case 'cite': return a.handle && a.purpose ? resolveCitation(ctx, { opaqueHandle: a.handle, purpose: a.purpose as Purpose }) : null;
    default: return null;
  }
}
