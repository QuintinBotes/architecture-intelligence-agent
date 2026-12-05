// CLI dispatch for `archintel workflow <sub>`: arguments to typed requests. Snapshot and mapping
// defaults come from the operator's run record, never from the requester's view.
import type { Purpose } from '../model.ts';
import { scenarioSnapshots } from '../packet.ts';
import { usageError } from '../util.ts';
import { compareOptions, compareSnapshots, migrationProposal, type CompareRequest, type Constraints } from './compare.ts';
import { ask, historyAsOf, impactOf, resolveCitation, type WorkflowContext } from './run.ts';
import { c4Views } from './views.ts';

export const WORKFLOW_ARGS = ['question', 'baseline', 'target', 'scope', 'mapping-version', 'entity', 'as-of', 'handle', 'purpose', 'loss-tolerance', 'latency-budget', 'team-capacity'];

/** The typed result; a missing required argument or unknown workflow is a USAGE error naming it (#108). */
export async function runWorkflow(sub: string | undefined, a: Record<string, string | undefined>, ctx: WorkflowContext): Promise<object> {
  const need = (n: string): string => a[n] || usageError(`missing --${n}`);
  const { baseline, target } = scenarioSnapshots(ctx.ingest, ctx.ingest.corpus);
  const cmp = (): CompareRequest => ({
    baselineId: a.baseline ?? baseline?.id ?? '', targetId: a.target ?? target?.id ?? '', scope: need('scope'), mappingVersion: a['mapping-version'] ?? ctx.ingest.versions.mappings,
  });
  const constraints = Object.fromEntries(Object.entries({ lossTolerance: a['loss-tolerance'], latencyBudget: a['latency-budget'], teamCapacity: a['team-capacity'] }).filter(([, v]) => v)) as Constraints;
  switch (sub) {
    case 'ask': return ask(ctx, { question: need('question') });
    case 'compare': return compareSnapshots(ctx, cmp());
    case 'impact': return impactOf(ctx, { entityId: need('entity') });
    case 'options': return compareOptions(ctx, { ...cmp(), constraints });
    case 'history': return historyAsOf(ctx, { asOf: need('as-of') });
    case 'migrate': return migrationProposal(ctx, cmp());
    case 'views': return c4Views(ctx, { scope: need('scope') });
    case 'cite': return resolveCitation(ctx, { opaqueHandle: need('handle'), purpose: need('purpose') as Purpose });
    default: return usageError(sub ? `unknown workflow ${sub}` : 'missing workflow');
  }
}
