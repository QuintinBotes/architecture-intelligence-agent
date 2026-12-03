// impactPaths (feature 006): bounded typed-edge traversal over an authorized view. An edge is a
// current claim; it is expanded only when the claim, both endpoints, its evidence and its premises
// are all in the view, so a path through hidden material simply does not exist here.
import type { ClaimKind, Corpus } from '../model.ts';
import { byKey } from '../util.ts';
import { requestId, type Envelope, type RequestContext } from './lexical.ts';

export const MAX_HOPS = 2;
const clampHops = (n = MAX_HOPS) => Math.min(Math.max(n, 1), MAX_HOPS);
export const IMPACT_PREDICATES = ['consumes', 'interacts', 'dispatches_to', 'calls'];

export type Direction = 'in' | 'out';
export interface PathsRequest { entityId: string; predicates?: string[]; direction: Direction; maxHops?: number }
export interface Edge { claimId: string; from: string; predicate: string; to: string; kind: ClaimKind }
/** `inferred` is set when any edge rests on inference, so such paths stay apart from observed and declared ones. */
export interface EdgePath { nodes: string[]; edges: Edge[]; inferred: boolean }
export interface PathsResult extends Envelope { entityId: string; direction: Direction; maxHops: number; paths: EdgePath[] }

/** Depth-first paths from the entity, at most MAX_HOPS, never revisiting a node (cycle guard). */
export function walkPaths(view: Corpus, req: PathsRequest): EdgePath[] {
  const hops = clampHops(req.maxHops);
  const predicates = req.predicates ?? IMPACT_PREDICATES;
  const entities = new Set(view.entities.map((e) => e.id)), claims = new Set(view.claims.map((k) => k.id)), spans = new Set(view.spans.map((s) => s.id));
  const edges = view.claims.filter((k) => k.state === 'current' && predicates.includes(k.predicate) && entities.has(k.subject) && entities.has(k.object)
    && k.evidence.every((e) => spans.has(e)) && k.premises.every((p) => claims.has(p)));
  const [near, far] = req.direction === 'in' ? (['object', 'subject'] as const) : (['subject', 'object'] as const);
  const paths: EdgePath[] = [];
  const walk = (nodes: string[], path: Edge[]) => {
    if (path.length >= hops) return;
    for (const k of edges.filter((x) => x[near] === nodes.at(-1)).sort(byKey((x) => x[far] + x.id))) {
      if (nodes.includes(k[far])) continue;
      const next = { nodes: [...nodes, k[far]], edges: [...path, { claimId: k.id, from: k.subject, predicate: k.predicate, to: k.object, kind: k.kind }] };
      paths.push({ ...next, inferred: next.edges.some((e) => e.kind === 'inferred') });
      walk(next.nodes, next.edges);
    }
  };
  if (entities.has(req.entityId)) walk([req.entityId], []);
  return paths;
}

export function impactPaths(view: Corpus, req: PathsRequest, ctx: RequestContext): PathsResult {
  const maxHops = clampHops(req.maxHops);
  const paths = walkPaths(view, req);
  return {
    schemaVersion: '1', requestId: requestId(ctx, 'impactPaths', req.entityId, req.predicates ?? null, req.direction, maxHops), asOf: ctx.asOf,
    coverage: paths.length ? 'supported' : 'unsupported', partial: false, entityId: req.entityId, direction: req.direction, maxHops, paths,
  };
}
