// `archintel suggest` (#191): draft import rules that hold at the baseline commit, as a Proposed decision record for a
// person to edit and accept. Every candidate is read by md2 and checked by the same import-rule code `check` uses; it
// is kept only when every row is `retained`. A draft is never a rule: only accepted records form targets.
import { claimsIn, importRows, moduleIn, snapshotFiles } from '../analysis.ts';
import { extractMarkdown, MD_PARSER } from '../extract/adr.ts';
import type { Claim, Corpus } from '../model.ts';
import { scenarioSnapshots } from '../packet.ts';
import { findById, PublicError } from '../util.ts';
import { authorized, DRAFT, type WorkflowContext } from './run.ts';

export interface SuggestResult { record: string; suggested: string[]; notSuggested: { sentence: string; why: string }[] }

/** `modules` is `dir/*`: each directory under dir is a module. */
export const suggest = (ctx: WorkflowContext, modules: string): Promise<SuggestResult> => authorized(ctx, DRAFT, (view) => suggestView(ctx, view, modules));

const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

function suggestView(ctx: WorkflowContext, view: Corpus, modules: string): SuggestResult {
  const b = scenarioSnapshots(ctx.ingest, ctx.ingest.corpus).baseline, snap = b && findById(view.snapshots, b.id);
  if (!snap) throw new PublicError('NOT_FOUND', 'No baseline snapshot is available to this requester.');
  const B = claimsIn(view, snap).filter((k) => k.state !== 'target');
  const path = (id: string) => id.slice('path:'.length), moduleOf = moduleIn(modules);
  const mods = [...new Set(snapshotFiles(view, snap).flatMap((f) => moduleOf(f) ?? []))].sort();
  if (!mods.length) throw new PublicError('NOT_FOUND', `No directory under ${modules.replace(/\/\*$/, '')} holds a file at this commit.`);
  // An importer outside every module is named by its top-level directory, except beside the modules, where `dir/*`
  // keeps a rule from allowing every module by accident.
  const top = modules.split('/')[0];
  const group = (f: string) => {
    const m = moduleOf(f), i = f.lastIndexOf('/');
    return `\`${m ? `${m}/**` : i < 0 ? f : f.split('/')[0] !== top ? `${f.split('/')[0]}/**` : `${f.slice(0, i)}/*`}\``;
  };
  const into = Map.groupBy(B.filter((k) => k.predicate === 'imports'), (k) => moduleOf(path(k.object)) ?? '');
  const notSuggested: SuggestResult['notSuggested'] = [];
  // #216: whether the modules import a dev-only package is a candidate like the others: kept only if it holds.
  const candidates = [`Each \`${modules}\` is free of import cycles.`, `Each \`${modules}\` is independent.`, `\`${modules.replace(/\*$/, '**')}\` does not import dev dependencies.`];
  const unimported: string[] = [];
  for (const m of mods) {
    const by = [...new Set((into.get(m) ?? []).map((k) => path(k.subject)).filter((f) => moduleOf(f) !== m).map(group))].sort();
    if (by.length) candidates.push(`\`${m}/**\` is imported only by ${list(by)}.`); else unimported.push(`\`${m}/**\``);
  }
  if (unimported.length) notSuggested.push({ sentence: list(unimported), why: 'Nothing outside them imports them; md2 has no sentence for an allowlist of none.' });
  // #209: the packages each module uses today, by package (`lodash/fp` is `lodash`), Node built-ins as `node:*`.
  const pkgOf = (s: string) => (s.startsWith('node:') ? 'node:*' : s.split('/').slice(0, s.startsWith('@') ? 2 : 1).join('/'));
  const uses = Map.groupBy(B.filter((k) => k.predicate === 'imports-package'), (k) => moduleOf(path(k.subject)) ?? '');
  for (const m of mods) {
    const pkgs = [...new Set((uses.get(m) ?? []).map((k) => pkgOf(k.object.slice('package:'.length))))].sort();
    if (pkgs.length) candidates.push(`\`${m}/**\` may only import packages ${list(pkgs.map((x) => `\`${x}\``))}.`);
  }

  const md = extractMarkdown(['## Decision', '', ...candidates].join('\n'));
  if (Object.keys(md.uninterpreted).length || md.statements.length !== candidates.length) throw new Error('a suggested sentence is not one md2 reads');
  const suggested: string[] = [];
  for (const st of md.statements) {
    const rule: Claim = {
      id: `suggest:${st.line}`, kind: 'declared', subject: `path:${st.subject}`, predicate: st.predicate, object: st.object, state: 'target', env: 'source-only',
      validFrom: null, validTo: null, evidence: [], premises: [], limitations: [], attrs: { ...st.settings }, createdBy: MD_PARSER,
    };
    const rows = importRows(view, snap, B, [rule], () => 'this draft', () => '');
    const open = rows.find((r) => r.classification !== 'retained');
    if (rows.length && !open) suggested.push(st.text);
    else notSuggested.push({ sentence: st.text, why: !open ? 'No row decides it.' : open.classification === 'changed' ? `${open.subject}: ${open.baseline.text}` : open.baseline.text });
  }

  const at = ctx.ingest.baselineCommit.slice(0, 12);
  const record = [
    '---', 'status: proposed', '---', `# Import rules under \`${modules}\` as they stand at ${at}`, '',
    `Drafted by \`archintel suggest\` from the imports at ${at}. Each sentence under Decision held there, checked by the same code \`archintel check\` uses. It says what is, not what should be: keep only the sentences that state a decision, give each a \`Rule <id> (MUST|SHOULD|MAY):\` prefix, and mark the record accepted. Until then it is no rule.`,
    '', '## Decision', '', ...(suggested.length ? suggested : ['<!-- No candidate holds at this commit. -->']), '',
    '## Consequences', '', '<!-- Why each kept rule matters: `archintel check` shows this text beside a failure. -->', '',
    ...(notSuggested.length ? ['## Not suggested', '', ...notSuggested.map((n) => `- ${n.sentence.replace(/\.$/, '')}: ${n.why}`), ''] : []),
  ].join('\n');
  return { record, suggested, notSuggested };
}
