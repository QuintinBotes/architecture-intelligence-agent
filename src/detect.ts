// Pattern detection (ADR-009, R8): detectors read structural facts (claims and entities) from the
// authorized view only. Names are never read, a disabled gate answers "not supported", and missing
// structure abstains; nothing is forced into a label.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatesFor, loadGates, type Gate, type GateFile, type PromotionEvidence } from './catalog.ts';
import type { Claim, Entity } from './model.ts';

export type FactClaim = Pick<Claim, 'id' | 'subject' | 'predicate' | 'object' | 'state' | 'attrs'>;
export interface Facts { claims: FactClaim[]; entities: Entity[] }
export interface Hypothesis {
  pattern: string; state: string; scope: string; status: 'match' | 'abstain';
  evidence: string[]; counterevidence: string[]; notes: string[];
}
export interface Detection { pattern: string; gate: Gate; result: 'not-supported' | 'match' | 'no-match' | 'abstain'; hypotheses: Hypothesis[]; limitations: string[] }
type Detector = (f: Facts) => Omit<Hypothesis, 'pattern'>[];

const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
const isInteraction = (k: FactClaim) => ['interacts', 'calls', 'consumes', 'publishes'].includes(k.predicate);

/** Publish-subscribe: a producer and at least two distinct subscriber components on one channel. */
const publishSubscribe: Detector = (f) => {
  const type = new Map(f.entities.map((e) => [e.id, e.type]));
  const pubs = f.claims.filter((k) => k.predicate === 'publishes');
  // A consumed API is a request-response dependency, not a channel.
  const subs = f.claims.filter((k) => k.predicate === 'consumes' && type.get(k.object) !== 'api');
  const sync = f.claims.filter((k) => ['interacts', 'calls'].includes(k.predicate) && (k.attrs.style ?? '').startsWith('sync'));
  return sorted([...pubs, ...subs].map((k) => `${k.state}\n${k.object}`)).map((key) => {
    const [state, scope] = key.split('\n');
    const P = pubs.filter((k) => k.state === state && k.object === scope), producers = new Set(P.map((k) => k.subject));
    const S = subs.filter((k) => k.state === state && k.object === scope && !producers.has(k.subject));
    const subscribers = sorted(S.map((k) => k.subject));
    const evidence = sorted([...P, ...S].map((k) => k.id));
    if (P.length && subscribers.length >= 2) {
      const parties = new Set([...producers, ...subscribers]);
      const counter = sync.filter((k) => k.state === state && parties.has(k.subject) && parties.has(k.object) && producers.has(k.subject) !== producers.has(k.object));
      return { state, scope, status: 'match' as const, evidence, counterevidence: sorted(counter.map((k) => k.id)),
        notes: [`${subscribers.length} distinct subscribers`, ...(counter.length ? ['Synchronous calls also link producer and subscribers at this scope'] : [])] };
    }
    const why = !P.length ? 'Subscribers visible but no producer' : !subscribers.length ? 'Producer visible but no subscriber'
      : 'One distinct subscriber: point-to-point (or competing consumers) and publish-subscribe cannot be told apart';
    return { state, scope, status: 'abstain' as const, evidence, counterevidence: [], notes: [why] };
  });
};

export const DETECTORS: Record<string, Detector> = { 'unknot/messaging.publish-subscribe': publishSubscribe };

const LIMITS = ['Structural facts visible to the requester only; names are not read; runtime behavior is not observed.'];

function run(f: Facts, pattern: string, detector: Detector, gate: Gate): Detection {
  const hypotheses = detector(f).map((h) => ({ pattern, ...h }));
  const result = hypotheses.some((h) => h.status === 'match') ? 'match' : hypotheses.length || !f.claims.some(isInteraction) ? 'abstain' : 'no-match';
  return { pattern, gate, result, hypotheses, limitations: [...LIMITS, ...(gate === 'experimental' ? ['Experimental detector: not validated on held-out data.'] : [])] };
}

export function detect(f: Facts, pattern: string, gates: GateFile = loadGates()): Detection {
  const gate = gatesFor(pattern, gates).detect, detector = DETECTORS[pattern];
  if (gate === 'disabled' || !detector) {
    return { pattern, gate, result: 'not-supported', hypotheses: [], limitations: [`Detection is not supported for ${pattern}; this says nothing about whether the pattern is present.`] };
  }
  return run(f, pattern, detector, gate);
}

/** Runs a detector over its fixtures (gate ignored: this is the evidence for changing the gate). */
export function evaluateFixtures(pattern: string, dir = join(import.meta.dirname, '..', 'fixtures', 'patterns', pattern.split('/')[1] ?? '')): PromotionEvidence {
  const detector = DETECTORS[pattern];
  const read = (d: string) => (existsSync(d) ? readdirSync(d).filter((n) => n.endsWith('.json')).sort().map((n) => JSON.parse(readFileSync(join(d, n), 'utf8'))) : []);
  if (!detector) return { fixtures: [], heldout: [] };
  const fixtures = read(dir).map((fx) => {
    const d = run(fx, pattern, detector, 'experimental');
    const keys = d.hypotheses.map((h) => `${h.state} ${h.scope} ${h.status}`).sort();
    return { kind: fx.kind as string, pass: d.result === fx.expect.result && JSON.stringify(keys) === JSON.stringify(fx.expect.hypotheses) };
  });
  const heldout = read(join(dir, 'heldout')).map((fx) => ({ predicted: run(fx, pattern, detector, 'experimental').result === 'match', actual: fx.expect.result === 'match' }));
  return { fixtures, heldout };
}
