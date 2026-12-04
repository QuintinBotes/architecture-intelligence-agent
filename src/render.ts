// Local, inert renderings of one packet (ADR-008). Every label comes from authorized claims.
import type { Packet } from './packet.ts';
import type { Claim, Corpus } from './model.ts';
import { sha256, stableStringify } from './util.ts';

export const TOOL_VERSION = 'archintel 0.1.0';
const LEGEND = 'observed = seen in a source revision; declared = stated in a document or configuration; inferred = derived from cited premises; proposed = possible future choice';

/** Strip anything Mermaid or Markdown could treat as active content. */
// Labels are always quoted; without quotes, brackets, braces or pipes they cannot become directives.
export const safe = (s: string) => s.replace(/[`"<>{}[\]|\\%]/g, ' ').replace(/\s+/g, ' ').trim();
const md = (s: string) => safe(s).replace(/\*/g, '');

interface Ctx { p: Packet; v: Corpus; handle: Map<string, string>; claim: Map<string, Claim> }

function context(p: Packet): Ctx {
  const handle = new Map(p.cited.map((s, i) => [s, `E${i + 1}`]));
  return { p, v: p.view, handle, claim: new Map(p.view.claims.map((k) => [k.id, k])) };
}
const ename = (c: Ctx, id: string) => c.v.entities.find((e) => e.id === id)?.name ?? id;

/** Evidence handles supporting a claim, premises included. */
function cites(c: Ctx, ids: string[]): string[] {
  const out = new Set<string>();
  const walk = (id: string, seen: Set<string>) => {
    const k = c.claim.get(id);
    if (!k || seen.has(id)) return;
    seen.add(id);
    k.evidence.forEach((e) => c.handle.has(e) && out.add(c.handle.get(e)!));
    k.premises.forEach((x) => walk(x, seen));
  };
  ids.forEach((id) => walk(id, new Set()));
  return [...out].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}
/** Claim IDs plus all their premises: every premise a packet names must resolve in it. */
function closure(c: Ctx, ids: string[]): Set<string> {
  const out = new Set<string>();
  const walk = (id: string) => { if (out.has(id) || !c.claim.has(id)) return; out.add(id); c.claim.get(id)!.premises.forEach(walk); };
  ids.forEach(walk);
  return out;
}
const citeText = (h: string[]) => (h.length ? h.map((x) => `[${x}]`).join('') : '[no evidence]');

function mermaid(c: Ctx, which: 'baseline' | 'target'): string {
  const p = c.p;
  const snap = which === 'baseline' ? p.baseline : p.target;
  const head = [
    `%% view: ${which} | concern: ${safe(p.concern)}`,
    `%% snapshot: ${snap ? safe(snap.label) + ' (' + snap.id + ')' : 'unavailable'} | as of: ${p.asOf} | requester: ${p.principal ?? 'none'}`,
    `%% legend: ${LEGEND}`,
    'flowchart LR',
  ];
  if (!snap) return [...head, '  none["No comparable evidence available"]', ''].join('\n');
  const rows = p.gaps.flatMap((g) => (which === 'baseline' ? g.baseline.claimIds : g.target.claimIds));
  const claims = [...new Set(rows)].map((id) => c.claim.get(id)!).filter(Boolean)
    .filter((k) => k.predicate === 'interacts' || k.predicate === 'exposes')
    .sort((a, b) => (a.subject + a.object < b.subject + b.object ? -1 : 1));
  const nodes = [...new Set(claims.flatMap((k) => [k.subject, k.object]))].sort();
  const nid = (id: string) => 'n' + sha256(id).slice(7, 15);
  const lines = nodes.map((n) => `  ${nid(n)}["${safe(ename(c, n))}"]`);
  for (const k of claims) {
    const label = k.predicate === 'exposes' ? 'exposes' : (k.attrs.style ?? 'interacts') + (k.attrs.via ? ' via ' + ename(c, k.attrs.via) : '');
    const kindText = which === 'baseline' && k.kind !== 'declared' ? `${k.kind}, source-only` : k.kind;
    lines.push(`  ${nid(k.subject)} -->|"${safe(label)} · ${kindText} · ${cites(c, [k.id]).join(' ')}"| ${nid(k.object)}`);
  }
  return [...head, ...lines, ''].join('\n');
}

function citationsJson(c: Ctx) {
  return c.p.cited.map((sid) => {
    const s = c.v.spans.find((x) => x.id === sid)!;
    const r = c.v.revisions.find((x) => x.id === s.revisionId)!;
    const item = c.v.items.find((i) => i.id === r.itemId)!;
    return {
      handle: c.handle.get(sid), spanId: sid, source: item.instance, item: item.nativeId, revision: r.nativeRevision,
      bodyDigest: r.bodyDigest, selector: s.selector, quoteDigest: s.quoteDigest, locator: s.sourceLocator,
      parser: r.parserVersion, claimKinds: [...new Set(c.v.claims.filter((k) => k.evidence.includes(sid)).map((k) => k.kind))].sort(),
    };
  });
}

function gapsJson(c: Ctx) {
  return {
    schemaVersion: '1', concern: c.p.concern, asOf: c.p.asOf, baseline: c.p.baseline, target: c.p.target, abstained: c.p.abstained,
    rows: c.p.gaps.map((g) => ({ ...g, baseline: { ...g.baseline, evidence: cites(c, g.baseline.claimIds) }, target: { ...g.target, evidence: cites(c, g.target.claimIds) } })),
    impact: { ...c.p.impact, paths: c.p.impact.paths.map((x) => ({ nodes: x.nodes.map((n) => ename(c, n)), owners: Object.fromEntries(Object.entries(x.owners).map(([k, v]) => [ename(c, k), v])), evidence: cites(c, x.claimIds) })) },
    claims: c.v.claims.filter((k) => closure(c, [...c.p.gaps.flatMap((g) => [...g.baseline.claimIds, ...g.target.claimIds]), ...c.p.impact.paths.flatMap((x) => x.claimIds)]).has(k.id))
      .map((k) => ({ id: k.id, kind: k.kind, subject: ename(c, k.subject), predicate: k.predicate, object: ename(c, k.object), state: k.state, env: k.env, validFrom: k.validFrom, attrs: k.attrs, limitations: k.limitations, premises: k.premises, evidence: cites(c, [k.id]), createdBy: k.createdBy })),
  };
}

/** Per-file limitation lines (from ingest) and the reason class each is grouped under; capture group 1 is the path. */
const PER_FILE: [RegExp, string][] = [
  [/^(.+)@\S+: partial coverage \(([^:)]+).*$/, 'partial coverage ($2)'],
  [/^(.+)@\S+ exceeds the size cap and was not read$/, 'exceeds the size cap, not read'],
  [/^(.+)@\S+ is not UTF-8 text and was not read$/, 'not UTF-8 text, not read'],
  [/^Extractor evidence for (.+) did not match the pinned blob and was dropped$/, 'extractor evidence did not match the pinned blob, dropped'],
];

/** Other limitations verbatim first, then per-file ones as one line per reason: count and three example paths. */
function groupedLimitations(all: string[]): string[] {
  const other: string[] = [], groups = new Map<string, string[]>();
  for (const l of all) {
    const hit = PER_FILE.find(([re]) => re.test(l));
    if (!hit) { other.push(l); continue; }
    const reason = l.replace(hit[0], hit[1]);
    groups.set(reason, [...(groups.get(reason) ?? []), hit[0].exec(l)![1]]);
  }
  return [...other, ...[...groups].map(([reason, paths]) =>
    `${paths.length} file${paths.length === 1 ? '' : 's'}: ${reason}, e.g. ${paths.slice(0, 3).join(', ')}; full list in limitations.json`)];
}

function proposal(c: Ctx): string {
  const p = c.p;
  const out: string[] = [];
  out.push(`# Proposal draft: ${md(p.concern)}`, '');
  out.push('> Status: **Draft for human review.** Generated from authorized evidence by deterministic templates; it decides nothing.', '');
  out.push(`- As of: ${p.asOf}`, `- Requester: ${p.principal ? `${p.principal} (pseudonymous)` : 'not recorded'}, policy epoch ${p.policyEpoch}`,
    `- Baseline: ${p.baseline ? md(p.baseline.label) : 'unavailable'}`, `- Target: ${p.target ? md(p.target.label) : 'unavailable'}`, '');
  out.push(`Legend: ${LEGEND}.`, '');
  out.push('## Gap ledger', '');
  if (p.abstained) out.push(`**Abstained:** ${p.abstained}`, '');
  else {
    out.push('| Row | Class | Baseline | Target | Verdict and next action |', '|---|---|---|---|---|');
    for (const g of p.gaps) out.push(`| ${md(g.subject)} | ${g.classification} | ${md(g.baseline.text)} ${citeText(cites(c, g.baseline.claimIds))} | ${md(g.target.text)} ${citeText(cites(c, g.target.claimIds))} | ${md(g.verdict)} Next: ${md(g.nextAction)} |`);
    out.push('');
  }
  out.push('## Impact: who may be affected if the subject changes', '');
  out.push(`Subject: ${md(ename(c, p.impact.subject))}.`, '');
  if (!p.impact.paths.length) out.push('No consumers found in visible evidence.', '');
  for (const x of p.impact.paths) out.push(`- ${x.nodes.map((n) => md(ename(c, n))).reverse().join(' → ')} (owner of ${md(ename(c, x.nodes.at(-1)!))}: ${md(x.owners[x.nodes.at(-1)!])}) ${citeText(cites(c, x.claimIds))}`);
  out.push('', ...p.impact.limitations.map((l) => `- ${md(l)}`), '');
  out.push('## Options', '', `${md(p.options.recommendation)}`, '');
  if (p.options.missingConstraints.length) out.push('Missing constraints to request:', ...p.options.missingConstraints.map((m) => `- ${md(m)}`), '');
  for (const o of p.options.options) {
    out.push(`### ${md(o.name)}`, '', md(o.summary), '');
    out.push('- Benefits: ' + (o.benefits.map(md).join('; ') || 'none stated'));
    out.push('- Costs and risks: ' + (o.costs.map(md).join('; ') || 'none stated'));
    out.push('- Prerequisites: ' + o.prerequisites.map(md).join('; '));
    out.push('- Discriminating validation: ' + o.validation.map(md).join('; '));
    if (o.catalogRefs.length) out.push('- Catalog descriptions (describe capability only, not a recommendation): ' + o.catalogRefs.join(', '));
    out.push('');
  }
  out.push('## Assumptions', '', '- Entity identities rest on the reviewed mapping recorded in the manifest.', '- The target is read as written; its approval status is shown, not inferred.', '');
  out.push('## Limitations and coverage', '', ...groupedLimitations(p.limitations).map((l) => `- ${md(l)}`), '');
  const next = [...new Set(p.gaps.map((g) => g.nextAction))];
  out.push('## Next observation', '', ...(next.length ? next.map((n) => `- ${md(n)}`) : ['- None: no comparison was possible with visible evidence.']), '');
  if (p.options.options.length) out.push('## Rollback criteria for any migration', '', '- Any increase in lost or duplicated messages beyond the approved budget.', '- Recovery after a dependency outage exceeds the agreed time.', '');
  out.push('## Evidence', '');
  for (const e of citationsJson(c)) out.push(`- [${e.handle}] ${md(e.source)} ${md(e.item)} @ ${md(e.revision)} ${e.selector.lines ? `lines ${e.selector.lines[0]}-${e.selector.lines[1]}` : ''}${e.selector.heading ? ` section "${md(e.selector.heading)}"` : ''}, quote ${e.quoteDigest}`);
  out.push('');
  return out.join('\n');
}

function adr(c: Ctx): string {
  const p = c.p;
  const changed = p.gaps.filter((g) => g.classification === 'changed');
  const it = changed[0]?.interaction;
  return [
    '---', 'status: proposed', `date: ${p.asOf.slice(0, 10)}`, 'decision-makers: architecture council (to be confirmed)', '---', '',
    `# ${it ? `${md(it.from)} to ${md(it.to)} interaction: close or revise the gap between source and target` : 'No decision to draft from visible evidence'}`, '',
    '> Proposed ADR generated for review. It is not an approved decision and changes nothing outside this file.', '',
    '## Context and problem statement', '',
    p.abstained ? md(p.abstained) : changed.map((g) => `${md(g.verdict)} ${citeText(cites(c, [...g.baseline.claimIds, ...g.target.claimIds]))}`).join('\n\n') || 'No interaction change found in visible evidence.', '',
    '## Decision drivers', '', ...(it ? [`- ${md(it.from)} availability when ${md(it.to)} is degraded`, '- Operational burden on the owning team', ...(it.targetStyle?.startsWith('async') ? ['- Duplicate and lost message handling'] : [])] : ['- None identified']), '',
    '## Considered options', '', ...p.options.options.map((o) => `- ${md(o.name)}`), '',
    '## Decision outcome', '', `No option chosen. ${md(p.options.recommendation)}`, '',
    '### Consequences', '', ...p.options.options.map((o) => `- ${md(o.name)}: good, ${o.benefits.map(md).join('; ') || 'none stated'}; bad, ${o.costs.map(md).join('; ') || 'none stated'}`), '',
    '### Confirmation', '', ...p.options.options.flatMap((o) => o.validation.map((v) => `- ${md(o.name)}: ${md(v)}`)), '',
    '## More information', '', '- Evidence handles resolve in citations.json; the gap ledger is in gaps.json and the proposal in proposal.md.', '',
  ].join('\n');
}

export function renderFiles(p: Packet): Record<string, string> {
  const c = context(p);
  const files: Record<string, string> = {
    'baseline.mmd': mermaid(c, 'baseline'),
    'target.mmd': mermaid(c, 'target'),
    'gaps.json': stableStringify(gapsJson(c)),
    'citations.json': stableStringify(citationsJson(c)),
    'proposal.md': proposal(c),
    'adr-proposed.md': adr(c),
    'limitations.json': stableStringify({ schemaVersion: '1', limitations: p.limitations }),
  };
  const inputDigest = sha256(stableStringify({ revisions: p.view.revisions.map((r) => r.bodyDigest).sort(), concern: p.concern, asOf: p.asOf, versions: p.versions }));
  files['manifest.json'] = stableStringify({
    schemaVersion: '1', tool: TOOL_VERSION, asOf: p.asOf, requester: p.principal, policyEpoch: p.policyEpoch, versions: p.versions,
    inputDigest, exportClass: 'internal', model: 'none', externalWrites: 'none',
    notice: 'Local draft. Uncontrolled after download: revocation cannot recall copies.',
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha256(v)]).sort()),
  });
  return files;
}
