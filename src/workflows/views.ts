// C4-style context and container views (feature 012 US4) as Mermaid. A node exists only as the end
// of a visible current claim, so every node and edge resolves to evidence; labels are inert text.
import type { Claim } from '../model.ts';
import type { Envelope } from '../retrieval/lexical.ts';
import { findById, byKey, sha256 } from '../util.ts';
import { authorized, DRAFT, envelope, inert, nameOf, spanIndex, type WorkflowContext } from './run.ts';

const PREDICATES = new Set(['interacts', 'consumes', 'publishes', 'calls', 'exposes']);
const LEVEL = /^(component|api|event|ambiguous|unresolved):/; // container level; code and endpoints sit below it
const LEGEND = 'observed = seen in a source revision; declared = stated in a document or configuration; inferred = derived from cited premises';

export interface ViewNode { id: string; name: string; type: string; evidence: string[] }
export interface ViewEdge { claimId: string; from: string; to: string; predicate: string; kind: string; env: string; evidence: string[] }
export interface Views extends Envelope { scope: string; abstained: string | null; nodes: ViewNode[]; edges: ViewEdge[]; cited: string[]; files: Record<string, string> }

export function c4Views(ctx: WorkflowContext, req: { scope: string }): Promise<Views> {
  return authorized(ctx, DRAFT, (view) => {
    const spans = spanIndex(view);
    const all = view.claims.filter((k) => k.state === 'current' && PREDICATES.has(k.predicate) && LEVEL.test(k.subject) && LEVEL.test(k.object))
      .sort(byKey((k) => `${k.subject}|${k.object}|${k.predicate}|${k.id}`));
    const touching = (set: Set<string>) => all.filter((k) => set.has(k.subject) || set.has(k.object));
    const context = touching(new Set([req.scope]));
    const container = touching(new Set(context.flatMap((k) => [k.subject, k.object])));
    const nid = (id: string) => 'n' + sha256(id).slice(7, 15);
    const typeOf = (id: string) => findById(view.entities, id)?.type ?? id.split(':')[0];
    const mermaid = (title: string, edges: Claim[]) => {
      const nodes = [...new Set(edges.flatMap((k) => [k.subject, k.object]))].sort();
      return [
        `%% C4 ${title} (approximation from visible claims) | scope: ${inert(nameOf(view, req.scope))} | as of: ${ctx.ingest.scenario.asOf} | requester: ${ctx.audit?.requesterHandle(ctx.principal) ?? 'none'}`,
        `%% legend: ${LEGEND}`,
        'flowchart LR',
        ...(nodes.length ? [] : ['  none["No visible evidence relates to this scope"]']),
        ...nodes.map((n) => `  ${nid(n)}["${inert(nameOf(view, n))} (${inert(typeOf(n))})"]`),
        ...edges.map((k) => `  ${nid(k.subject)} -->|"${inert(`${k.predicate}${k.attrs.style ? ' ' + k.attrs.style : ''} · ${k.kind}, ${k.env}`)}"| ${nid(k.object)}`),
        '',
      ].join('\n');
    };
    const edges = container.map((k): ViewEdge => ({ claimId: k.id, from: k.subject, to: k.object, predicate: k.predicate, kind: k.kind, env: k.env, evidence: spans([k.id]) }));
    const nodes = [...new Set(container.flatMap((k) => [k.subject, k.object]))].sort()
      .map((n): ViewNode => ({ id: n, name: nameOf(view, n), type: typeOf(n), evidence: spans(container.filter((k) => k.subject === n || k.object === n).map((k) => k.id)) }));
    const cited = [...new Set(edges.flatMap((e) => e.evidence))].sort();
    return {
      ...envelope(ctx, 'c4Views', req.scope, edges.length ? 'supported' : 'unsupported'), scope: req.scope,
      abstained: edges.length ? null : 'No visible evidence relates to this scope.', nodes, edges, cited,
      files: { 'context.mmd': mermaid('context', context), 'container.mmd': mermaid('container', container) },
    };
  });
}
