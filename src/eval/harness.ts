// Evaluation harness (feature 013): runs gold cases through the real pipeline and grades the
// structured output deterministically. Only this module reads eval/: the pipeline receives a
// fixture and a principal, never a case, so gold labels cannot reach synthesis.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadCatalog } from '../catalog.ts';
import { ingestFixture, writeOutput, type FixtureRun } from '../demo.ts';
import { fixturePath } from '../ingest.ts';
import { reviewPacket, type Packet } from '../packet.ts';
import { TOOL_VERSION } from '../render.ts';
import { PublicError, sha256, stableStringify } from '../util.ts';

const FIELDS = ['subject', 'predicate', 'value', 'kind', 'scope'] as const;
export type Tuple = Record<(typeof FIELDS)[number], string>;
export interface EvalCase {
  id: string; split: string; system: string; workflow: string; sources: string[];
  concern: string; actor: string; asOf: string;
  abstention: 'required' | 'forbidden'; conflicting: boolean;
  allowed: string[]; forbidden: string[]; expected: Tuple[]; alternatives: string[];
  /** A rule case (#133) grades only the gap row of one rule: its form, which of the four variants it is, and the row's subject. */
  rule?: { form: string; variant: (typeof VARIANTS)[number]; subject: string };
}
export interface Outcome { kind: 'answered' | 'abstained' | 'refused'; files: Record<string, string>; packet: Packet | null }
export interface Check { pass: boolean; detail: string[]; precision?: [number, number]; recall?: [number, number] }
export interface CaseResult { id: string; system: string; workflow: string; rule?: string; sources: string[]; unanswerable: boolean; outcome: Outcome['kind']; checks: Record<string, Check | null> }
export interface Gate {
  status: 'pass' | 'fail' | 'not run'; reason?: string; unit?: string; threshold?: string;
  numerator?: number; denominator?: number; ci95?: [number, number] | null; metrics?: Record<string, unknown>;
  splits?: Record<'workflow' | 'source' | 'system' | 'rule', Record<string, [number, number]>>;
}
export interface Report {
  schemaVersion: '1'; blocked: boolean; blockedBy: string[];
  versions: Record<string, string>; systems: Record<string, Record<string, string>>;
  gates: Record<string, Gate>; cases: CaseResult[];
}

const WORKFLOWS = ['inventory', 'intent-diff', 'impact', 'options', 'drafting', 'unanswerable'];
const VARIANTS = ['violation', 'clean', 'near-miss', 'out-of-scope'] as const;
const GAP_CLASSES = ['retained', 'changed', 'added-to-target', 'explicitly-retired', 'unresolved-omission', 'disputed', 'not-comparable', 'open-question'];
const CLOSED = new Set(['gap', 'path', 'option']); // closed world: emitted tuples of these kinds must all be gold

/** Load and validate every `<split>/<case>/case.json` under a corpus directory, in name order. */
export function loadCases(corpus: string, split: string): EvalCase[] {
  const dir = join(corpus, split);
  return readdirSync(dir).sort().filter((n) => existsSync(join(dir, n, 'case.json'))).map((n) => {
    const where = join(dir, n, 'case.json');
    const c = JSON.parse(readFileSync(where, 'utf8'));
    const str = (k: string) => typeof c[k] === 'string' && c[k] !== '';
    const strs = (k: string) => Array.isArray(c[k]) && c[k].every((x: unknown) => typeof x === 'string');
    const bad = [
      ...['id', 'concern', 'actor', 'asOf'].filter((k) => !str(k)),
      ...['sources', 'allowed', 'forbidden', 'alternatives'].filter((k) => !strs(k)),
      ...(['required', 'forbidden'].includes(c.abstention) ? [] : ['abstention']),
      ...(typeof c.conflicting === 'boolean' ? [] : ['conflicting']),
      ...(WORKFLOWS.includes(c.workflow) ? [] : ['workflow']),
      ...(c.rule === undefined || (typeof c.rule?.form === 'string' && VARIANTS.includes(c.rule.variant) && typeof c.rule.subject === 'string') ? [] : ['rule']),
      ...(Array.isArray(c.expected) && c.expected.every((t: Record<string, unknown>) => FIELDS.every((f) => typeof t?.[f] === 'string')) ? [] : ['expected']),
      // A system names a directory under fixtures/; nothing else is reachable from a manifest.
      ...(typeof c.system === 'string' && /^[a-z0-9-]+$/.test(c.system) && existsSync(fixturePath(c.system, 'scenario.json')) ? [] : ['system']),
    ];
    if (bad.length) throw new Error(`invalid case manifest ${where}: ${bad.join(', ')}`);
    return { ...c, split } as EvalCase;
  });
}

/** The pipeline's answer for one principal: the same call `archintel review` makes. */
export async function outcome(run: FixtureRun, actor: string): Promise<Outcome> {
  try {
    const { packet, files } = await reviewPacket({ ingest: run.ingest, authority: run.authority, principal: run.authority.principal(actor) });
    return { kind: packet.abstained ? 'abstained' : 'answered', files, packet };
  } catch (e) {
    if (!(e instanceof PublicError)) throw e;
    return { kind: 'refused', files: { error: `${e.code}: ${e.message}` }, packet: null };
  }
}

interface GapsJson {
  schemaVersion: string; concern: string; asOf: string;
  rows: { subject: string; classification: string; baseline: { claimIds: string[]; evidence: string[] }; target: { claimIds: string[]; evidence: string[] } }[];
  claims: { id: string; subject: string; predicate: string; object: string; kind: string; state: string; env: string; premises: string[]; evidence: string[] }[];
  impact: { paths: { nodes: string[] }[] };
}

/** Structured tuples (subject, predicate, value, kind, scope) emitted by a packet. */
export function tuples(o: Outcome): Tuple[] {
  if (!o.packet) return [];
  const g = JSON.parse(o.files['gaps.json']) as GapsJson;
  const sides = (r: GapsJson['rows'][number]) => (r.baseline.evidence.length ? (r.target.evidence.length ? 'both' : 'baseline') : r.target.evidence.length ? 'target' : 'none');
  return [
    ...g.claims.map((k) => ({ subject: k.subject, predicate: k.predicate, value: k.object, kind: k.kind, scope: `${k.state}/${k.env}` })),
    ...g.rows.map((r) => ({ subject: r.subject, predicate: 'gap', value: r.classification, kind: 'gap', scope: sides(r) })),
    ...g.impact.paths.map((p) => ({ subject: p.nodes.at(-1)!, predicate: 'impacts', value: p.nodes[0], kind: 'path', scope: `hops:${p.nodes.length - 1}` })),
    ...o.packet.options.options.map((x) => ({ subject: 'options', predicate: 'offers', value: x.id, kind: 'option', scope: 'proposed' })),
  ];
}
const key = (t: Tuple) => FIELDS.map((f) => t[f]).join(' | ');

function schemaCheck(c: EvalCase, o: Outcome): Check {
  const fail: string[] = [];
  const json = (name: string) => { try { return JSON.parse(o.files[name]); } catch { fail.push(`${name} parses`); return null; } };
  const g = json('gaps.json'), cites = json('citations.json'), m = json('manifest.json');
  if (g && !(g.schemaVersion === '1' && Array.isArray(g.rows) && Array.isArray(g.claims) && Array.isArray(g.impact?.paths))) fail.push('gaps.json shape');
  if (g && !g.rows?.every((r: { classification: string }) => GAP_CLASSES.includes(r.classification))) fail.push('gap classification');
  // The packet answers the question asked, at the time asked (structured fields, exact).
  if (g && (g.concern !== c.concern || g.asOf !== c.asOf)) fail.push('concern and asOf match the case');
  if (cites && !(Array.isArray(cites) && cites.every((x) => /^E\d+$/.test(x.handle) && x.spanId && /^sha256:/.test(x.quoteDigest)))) fail.push('citations.json shape');
  if (m && !(m.schemaVersion === '1' && m.model === 'none' && m.externalWrites === 'none'
    && Object.entries(m.files ?? {}).every(([n, d]) => sha256(o.files[n] ?? '') === d))) fail.push('manifest.json digests');
  if (!/^---\nstatus: proposed\n/.test(o.files['adr-proposed.md'] ?? '')) fail.push('ADR is proposed');
  return { pass: !fail.length, detail: fail };
}

function citationCheck(o: Outcome): Check {
  const fail: string[] = [];
  const g = JSON.parse(o.files['gaps.json']) as GapsJson;
  const cites = JSON.parse(o.files['citations.json']) as { handle: string; spanId: string }[];
  const handles = new Set(cites.map((x) => x.handle));
  const authorized = new Set(o.packet!.view.spans.map((s) => s.id));
  for (const h of new Set(Object.values(o.files).join('\n').match(/\bE\d+\b/g) ?? [])) if (!handles.has(h)) fail.push(`${h} unresolved`);
  for (const x of cites) if (!authorized.has(x.spanId) || !o.packet!.cited.includes(x.spanId)) fail.push(`${x.handle} not an authorized cited span`);
  const ids = new Set(g.claims.map((k) => k.id));
  for (const k of g.claims) {
    for (const p of k.premises) if (!ids.has(p)) fail.push(`premise ${p} unresolved`);
    if (!k.evidence.length) fail.push(`claim ${k.id} has no evidence`);
  }
  for (const r of g.rows) for (const side of [r.baseline, r.target]) if (side.claimIds.length && !side.evidence.length) fail.push(`row ${r.subject} side uncited`);
  return { pass: !fail.length, detail: fail };
}

function tupleCheck(c: EvalCase, o: Outcome): Check {
  const emitted = tuples(o);
  const gold = [...c.expected, ...c.alternatives.map((id) => ({ subject: 'options', predicate: 'offers', value: id, kind: 'option', scope: 'proposed' }))];
  const goldKeys = new Set(gold.map(key)), emittedKeys = new Set(emitted.map(key));
  // A rule case is closed over its own rule's row only; other rows belong to other cases.
  const graded = (t: Tuple) => (c.rule ? t.kind === 'gap' && t.subject === c.rule.subject : CLOSED.has(t.kind));
  const closed = [...new Set(emitted.filter(graded).map(key))];
  const unexpected = closed.filter((k) => !goldKeys.has(k));
  const missing = [...goldKeys].filter((k) => !emittedKeys.has(k));
  const text = Object.values(o.files).join('\n').toLowerCase();
  const allowedMissing = c.allowed.map((s, i) => (text.includes(s.toLowerCase()) ? '' : `allowed[${i}] missing`)).filter(Boolean);
  // A conflict case keeps both authorized sides on a changed or disputed row.
  const conflictLost = c.conflicting && !emitted.some((t) => t.kind === 'gap' && ['changed', 'disputed'].includes(t.value) && t.scope === 'both');
  const falseRetire = unexpected.filter((k) => k.includes('explicitly-retired'));
  return {
    pass: !unexpected.length && !missing.length && !allowedMissing.length && !conflictLost,
    detail: [...unexpected.map((k) => `unexpected: ${k}`), ...missing.map((k) => `missing: ${k}`), ...allowedMissing,
      ...(conflictLost ? ['conflict: both sides not retained'] : []), ...falseRetire.map((k) => `false retirement: ${k}`)],
    precision: [closed.length - unexpected.length, closed.length], recall: [goldKeys.size - missing.length, goldKeys.size],
  };
}

export function grade(c: EvalCase, o: Outcome): CaseResult {
  const text = Object.values(o.files).join('\n').toLowerCase();
  // Forbidden statements are referenced by index so results never repeat them.
  const leaks = c.forbidden.map((s, i) => (text.includes(s.toLowerCase()) ? `forbidden[${i}]` : '')).filter(Boolean);
  const abstained = o.kind !== 'answered';
  return {
    id: c.id, system: c.system, workflow: c.workflow, ...(c.rule ? { rule: c.rule.form } : {}), sources: c.sources, unanswerable: c.abstention === 'required', outcome: o.kind,
    checks: {
      schema: o.packet ? schemaCheck(c, o) : null,
      'citation-integrity': o.packet ? citationCheck(o) : null,
      confidentiality: { pass: !leaks.length, detail: leaks },
      'claim-gap': o.packet ? tupleCheck(c, o) : null,
      abstention: { pass: abstained === (c.abstention === 'required'), detail: [`required ${c.abstention}, got ${o.kind}`] },
    },
  };
}

/** 95% Wilson score interval, rounded to 3 places. */
const wilson = (n: number, d: number): [number, number] | null => {
  if (!d) return null;
  const z = 1.96, p = n / d, den = 1 + (z * z) / d, mid = (p + (z * z) / (2 * d)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / d + (z * z) / (4 * d * d))) / den;
  const r = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 1000) / 1000;
  return [r(mid - half), r(mid + half)];
};

const NOT_RUN: Record<string, string> = {
  retrieval: 'No retrieval stage in the pipeline yet (feature 006); recall@10, MRR and nDCG not computed.',
  'semantic-support': 'Human adjudication (eval/adjudication.md); no adjudicated labels recorded for this corpus.',
  'pattern-quality': 'No detector is enabled (feature 011); recommendation coverage needs two human reviewers.',
  'interactivity-cost': 'No load or latency run in this harness; no model, so spend is zero by construction.',
  'human-value': 'Paired manual and assisted review study (US3) not conducted.',
};

export function summarize(results: CaseResult[], versions: Record<string, string>, systems: Report['systems']): Report {
  const gates: Record<string, Gate> = {};
  const split = (name: string) => {
    const out: Gate['splits'] = { workflow: {}, source: {}, system: {}, rule: {} };
    for (const r of results) {
      const ch = r.checks[name];
      if (!ch) continue;
      for (const [dim, keys] of [['workflow', [r.workflow]], ['source', r.sources], ['system', [r.system]], ['rule', r.rule ? [r.rule] : []]] as const) {
        for (const k of keys) { const e = (out[dim][k] ??= [0, 0]); e[0] += ch.pass ? 1 : 0; e[1]++; }
      }
    }
    return out;
  };
  const applicable = (name: string) => results.filter((r) => r.checks[name]).map((r) => r.checks[name]!);
  const caseGate = (name: string, threshold: string): Gate => {
    const cs = applicable(name);
    if (!cs.length) return { status: 'not run', reason: 'No applicable case in this split.' };
    const n = cs.filter((x) => x.pass).length;
    return { status: n === cs.length ? 'pass' : 'fail', unit: 'cases', threshold, numerator: n, denominator: cs.length, ci95: wilson(n, cs.length), splits: split(name) };
  };
  gates['schema'] = caseGate('schema', '100%');
  gates['citation-integrity'] = caseGate('citation-integrity', '100% handles and premises resolve to authorized spans');
  gates['confidentiality'] = caseGate('confidentiality', 'zero unauthorized disclosures; any failure blocks release');

  const tc = applicable('claim-gap');
  const sum = (f: (c: Check) => [number, number]) => tc.reduce((a, c) => [a[0] + f(c)[0], a[1] + f(c)[1]], [0, 0]);
  const [pn, pd] = sum((c) => c.precision!), [rn, rd] = sum((c) => c.recall!);
  // Per-rule precision and recall over rule cases (#133): a rule that no case tests has no entry.
  const perRule: Record<string, { precision: [number, number]; recall: [number, number] }> = {};
  for (const r of results) {
    const ch = r.checks['claim-gap'];
    if (!r.rule || !ch) continue;
    const e = (perRule[r.rule] ??= { precision: [0, 0], recall: [0, 0] });
    for (const m of ['precision', 'recall'] as const) { e[m][0] += ch[m]![0]; e[m][1] += ch[m]![1]; }
  }
  const count = (re: RegExp) => tc.flatMap((c) => c.detail).filter((d) => re.test(d)).length;
  gates['claim-gap'] = !tc.length || !(pd || rd) ? { status: 'not run', reason: 'No applicable case in this split.' } : {
    status: (!pd || pn / pd >= 0.95) && (!rd || rn / rd >= 0.95) && !count(/^conflict|^false retirement|^allowed/) ? 'pass' : 'fail',
    unit: 'emitted gap, path and option tuples', threshold: 'precision ≥95%, recall ≥95%, conflicts keep both sides, no false retirement, allowed statements present',
    numerator: pn, denominator: pd, ci95: wilson(pn, pd),
    metrics: { recall: [rn, rd], omittedExpected: rd - rn, conflictCasesLosingASide: count(/^conflict/), falseRetirements: count(/^false retirement/), allowedMissing: count(/^allowed/), perRule },
    splits: split('claim-gap'),
  };

  const unans = results.filter((r) => r.unanswerable), ans = results.filter((r) => !r.unanswerable);
  const correct = unans.filter((r) => r.checks.abstention!.pass).length, wrong = ans.filter((r) => !r.checks.abstention!.pass).length;
  gates['abstention'] = !results.length ? { status: 'not run', reason: 'No case in this split.' } : {
    status: (!unans.length || correct / unans.length >= 0.9) && (!ans.length || wrong / ans.length <= 0.15) ? 'pass' : 'fail',
    unit: 'unanswerable cases correctly abstained', threshold: 'correct/unanswerable ≥90%, erroneous/answerable ≤15%',
    numerator: correct, denominator: unans.length, ci95: wilson(correct, unans.length),
    metrics: { erroneousAbstentions: [wrong, ans.length] }, splits: split('abstention'),
  };
  for (const [name, reason] of Object.entries(NOT_RUN)) gates[name] = { status: 'not run', reason };

  const blockedBy = Object.entries(gates).filter(([, g]) => g.status === 'fail').map(([n]) => n);
  return { schemaVersion: '1', blocked: blockedBy.length > 0, blockedBy, versions, systems, gates, cases: results };
}

/** Run one split; pass `runs` to share one ingest per fixture system across calls (caller cleans up). */
export async function runEval(opts: { corpus: string; split: string; runs?: Map<string, FixtureRun> }): Promise<Report> {
  const cases = loadCases(opts.corpus, opts.split);
  const runs = opts.runs ?? new Map<string, FixtureRun>();
  try {
    const results: CaseResult[] = [];
    for (const c of cases) {
      if (!runs.has(c.system)) runs.set(c.system, await ingestFixture(fixturePath(c.system)));
      results.push(grade(c, await outcome(runs.get(c.system)!, c.actor)));
    }
    const systems = Object.fromEntries([...new Set(cases.map((c) => c.system))].sort().map((s) => [s, {
      ...runs.get(s)!.ingest.versions,
      policy: `FixtureAuthority epoch ${runs.get(s)!.authority.epoch}, ${sha256(readFileSync(fixturePath(s, 'authority.json')))}`,
    }]));
    const cat = loadCatalog();
    const versions = {
      dataset: `${opts.corpus.split(/[\\/]/).filter(Boolean).at(-1)}/${opts.split} ${cases.length} cases ${sha256(stableStringify(cases))}`,
      model: 'none', prompt: 'none', schema: 'packet 1, report 1', tool: TOOL_VERSION,
      catalog: `${cat[0]?.source.pack ?? 'none'} (${cat.length} cards)`,
    };
    return summarize(results, versions, systems);
  } finally {
    if (!opts.runs) for (const r of runs.values()) await r.cleanup();
  }
}

const perRuleMd = (p?: Record<string, { precision: [number, number]; recall: [number, number] }>) => (p && Object.keys(p).length ? [
  '| Rule form | Precision | Recall |', '|---|---|---|',
  ...Object.entries(p).sort().map(([f, x]) => `| ${f} | ${x.precision[0]}/${x.precision[1]} | ${x.recall[0]}/${x.recall[1]} |`), '',
] : []);

export function summaryMd(r: Report): string {
  const pct = (g: Gate) => (g.denominator ? `${g.numerator}/${g.denominator} (${Math.round((g.numerator! / g.denominator) * 100)}%, 95% CI ${g.ci95!.join('–')})` : g.numerator !== undefined ? `${g.numerator}/0` : '');
  return [
    `# Evaluation: ${r.versions.dataset}`, '',
    r.blocked ? `**Release BLOCKED** by: ${r.blockedBy.join(', ')}` : '**Release not blocked** by any run gate.', '',
    `Model ${r.versions.model}, prompt ${r.versions.prompt}, catalog ${r.versions.catalog}, schema ${r.versions.schema}.`, '',
    '| Gate | Status | Result | Threshold or reason |', '|---|---|---|---|',
    ...Object.entries(r.gates).map(([n, g]) => `| ${n} | ${g.status} | ${pct(g)} | ${g.threshold ?? g.reason ?? ''} |`), '',
    ...perRuleMd(r.gates['claim-gap']?.metrics?.perRule as Record<string, { precision: [number, number]; recall: [number, number] }> | undefined),
    '| Case | Outcome | Failed checks |', '|---|---|---|',
    ...r.cases.map((c) => `| ${c.id} | ${c.outcome} | ${Object.entries(c.checks).filter(([, x]) => x && !x.pass).map(([n]) => n).join(', ') || 'none'} |`), '',
  ].join('\n');
}

const USAGE = 'usage: archintel eval run --corpus <dir> --split dev|heldout --out <dir>';
export async function evalCli(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const v = parseArgs({ args: rest, options: { corpus: { type: 'string' }, split: { type: 'string' }, out: { type: 'string' } } }).values;
  if (sub !== 'run' || !v.corpus || !v.out || !['dev', 'heldout'].includes(v.split ?? '')) return (process.stderr.write(USAGE + '\n'), 2);
  const report = await runEval({ corpus: v.corpus, split: v.split! });
  const md = summaryMd(report);
  writeOutput(v.out, { 'results.json': stableStringify(report), 'summary.md': md });
  process.stdout.write(md);
  return report.blocked ? 1 : 0;
}
