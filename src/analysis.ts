// Comparison, impact and options over an authorized view. Nothing here sees hidden material:
// callers pass the output of authorizedView, so counts and paths cannot depend on it.
import { pattern } from './catalog.ts';
import type { Claim, Corpus, Snapshot } from './model.ts';
import { walkPaths } from './retrieval/edges.ts';
import { findById, byKey, hid } from './util.ts';

export type GapClass = 'retained' | 'changed' | 'added-to-target' | 'explicitly-retired' | 'unresolved-omission' | 'disputed' | 'not-comparable' | 'open-question';
export interface GapRow {
  id: string; subject: string; classification: GapClass;
  interaction?: { from: string; to: string; baselineStyle?: string; targetStyle?: string; via?: string };
  baseline: { text: string; claimIds: string[] };
  target: { text: string; claimIds: string[] };
  verdict: string; nextAction: string; unknowns: string[];
}

/** Claims whose every evidence revision is in the snapshot, premises included recursively. */
export function claimsIn(view: Corpus, snap: Snapshot): Claim[] {
  const revs = new Set(snap.revisionIds);
  const spanRev = new Map(view.spans.map((s) => [s.id, s.revisionId]));
  const byId = new Map(view.claims.map((k) => [k.id, k]));
  const memo = new Map<string, boolean>();
  const inSnap = (k: Claim): boolean => {
    if (memo.has(k.id)) return memo.get(k.id)!;
    memo.set(k.id, false);
    const ok = k.evidence.every((e) => revs.has(spanRev.get(e) ?? '')) && k.premises.every((p) => byId.has(p) && inSnap(byId.get(p)!));
    memo.set(k.id, ok);
    return ok;
  };
  return view.claims.filter(inSnap);
}

const name = (view: Corpus, id: string) => findById(view.entities, id)?.name ?? id;
const styleText = (s: string | undefined) =>
  ({ 'sync-http': 'synchronous HTTP call', sync: 'synchronous call', 'async-event': 'asynchronous event' } as Record<string, string>)[s ?? ''] ?? 'interaction (style unspecified)';

export function compare(view: Corpus, baseline: Snapshot, target: Snapshot, asOf: string): GapRow[] {
  // Decision records kept in the repository (#125) are in the baseline's revisions; their target claims are not source facts.
  const B = claimsIn(view, baseline).filter((k) => k.state !== 'target'), T = claimsIn(view, target);
  const rows: GapRow[] = [];
  const tDecl = T.filter((k) => k.kind === 'declared');
  const byId = new Map(view.claims.map((k) => [k.id, k]));
  // Status and dates come from the declared statement a target claim rests on: itself or its first premise.
  const stated = (k: Claim): Claim => { const p = k.kind === 'declared' ? undefined : byId.get(k.premises[0] ?? ''); return p ? stated(p) : k; };
  const targetText = (k: Claim) => {
    const approval = stated(k).attrs.approval ?? 'unknown';
    return approval === 'accepted' || approval === 'approved' ? 'approved target' : `target with approval status "${approval}" (not an approved decision)`;
  };
  const dueText = (k: Claim) => {
    const s = stated(k);
    return !s.validFrom ? 'No target date in visible evidence.' : s.validFrom > asOf ? `Target date ${s.attrs.targetDate} not yet due.` : 'Target date has passed.';
  };
  // Compare style families (sync-http is a sync call); raw styles stay in the row text.
  const fam = (st: string | undefined) => (st ?? '').split('-')[0];
  const terms = (k: Claim) => { const s = stated(k); return [fam(k.attrs.style), s.attrs.approval, s.attrs.targetDate, s.validFrom].join('|'); };
  const DISPUTED = {
    classification: 'disputed' as const, nextAction: 'Ask the target owner which statement is intended.',
    verdict: 'Requires review: the target states conflicting interaction styles, approval statuses or target dates for this pair. All statements are kept; none is chosen.',
  };
  const scope = new Set(T.filter((k) => k.predicate === 'interacts').flatMap((k) => [k.subject, k.object]));

  const pairKey = (k: Claim) => `${k.subject}->${k.object}`;
  const bI = B.filter((k) => k.predicate === 'interacts'), tI = T.filter((k) => k.predicate === 'interacts');
  const retired = new Set(tDecl.filter((k) => k.predicate === 'retires-call').map(pairKey));
  const pairs = [...new Set([...bI, ...tI].map(pairKey))].sort();
  for (const p of pairs) {
    const b = bI.filter((k) => pairKey(k) === p), t = tI.filter((k) => pairKey(k) === p);
    const [from, to] = p.split('->');
    const subject = `${name(view, from)} → ${name(view, to)}`;
    const bText = b.length ? `${b.map((k) => styleText(k.attrs.style)).join('; ')} inferred from source; production use unknown.` : 'Not present in visible baseline evidence.';
    const tText = t.length ? `${t.map((k) => `${styleText(k.attrs.style)}${k.attrs.via ? ` via ${name(view, k.attrs.via)}` : ''} per ${targetText(k)}`).join('; ')}.` : 'Not mentioned in target.';
    const unknowns = ['Production behavior: no approved runtime observation in visible evidence'];
    const conflict = new Set(t.map(terms)).size > 1;
    if (b.length && t.length) {
      const same = b.some((x) => t.some((y) => fam(x.attrs.style) === fam(y.attrs.style) && fam(x.attrs.style) !== 'unspecified'));
      rows.push({
        id: hid('gap', p, 'interaction'), subject, classification: same ? 'retained' : 'changed',
        interaction: { from: name(view, from), to: name(view, to), baselineStyle: b[0].attrs.style, targetStyle: t[0].attrs.style, via: t[0].attrs.via && name(view, t[0].attrs.via) },
        baseline: { text: bText, claimIds: b.map((k) => k.id) }, target: { text: tText, claimIds: t.map((k) => k.id) },
        verdict: same ? 'Baseline source matches the target interaction style.'
          : `Candidate change in interaction, not proven noncompliance: source shows a ${styleText(b[0].attrs.style)}, the ${targetText(t[0])} specifies ${styleText(t[0].attrs.style)}. ${dueText(t[0])}`,
        nextAction: 'Ask the release owner to map the deployed artifact to a commit and supply an approved runtime sample for this path.',
        unknowns, ...(conflict ? DISPUTED : {}),
      });
    } else if (b.length) {
      if (!scope.has(from) && !scope.has(to)) continue;
      const isRetired = retired.has(p);
      rows.push({
        id: hid('gap', p, 'interaction'), subject, classification: isRetired ? 'explicitly-retired' : 'unresolved-omission',
        baseline: { text: bText, claimIds: b.map((k) => k.id) }, target: { text: isRetired ? 'Target states this interaction is retired.' : tText, claimIds: [] },
        verdict: isRetired ? 'Retirement is declared intent; deployed retirement needs dated runtime evidence.' : 'Present in source, omitted from the target without a retirement decision.',
        nextAction: isRetired ? 'Collect runtime evidence after the retirement date.' : 'Ask the target owner whether the omission is deliberate before recommending removal.',
        unknowns,
      });
    } else {
      rows.push({
        id: hid('gap', p, 'interaction'), subject, classification: 'added-to-target',
        baseline: { text: bText, claimIds: [] }, target: { text: tText, claimIds: t.map((k) => k.id) },
        verdict: 'Desired in the target; absence from visible source does not prove it is absent today.', nextAction: 'Confirm no existing implementation outside the visible scope.', unknowns,
        ...(conflict ? DISPUTED : {}),
      });
    }
  }

  // Routes the changed interaction depends on: kept in source, never addressed by the target.
  for (const row of rows.filter((r) => r.classification === 'changed')) {
    const endpoints = new Set(bI.filter((k) => row.baseline.claimIds.includes(k.id)).map((k) => k.attrs.endpoint).filter(Boolean));
    for (const ex of B.filter((k) => k.predicate === 'exposes' && endpoints.has(name(view, k.object)))) {
      rows.push({
        id: hid('gap', ex.id, 'route'), subject: `${name(view, ex.subject)} route ${name(view, ex.object)}`, classification: 'unresolved-omission',
        baseline: { text: `Declared in the ${name(view, ex.subject)} contract at the baseline revision.`, claimIds: [ex.id] },
        target: { text: 'Not mentioned; no retirement decision.', claimIds: [] },
        verdict: 'Unresolved omission. Do not recommend removal until compatibility and observed consumers are checked.',
        nextAction: 'Check consumers of this route with an approved runtime sample and the API owner.', unknowns: ['Other consumers outside visible evidence'],
      });
    }
  }

  // Ownership of everything the comparison touches.
  for (const e of [...scope].sort()) {
    if (!e.startsWith('component:')) continue;
    const owners = view.claims.filter((k) => k.predicate === 'owned_by' && k.subject === e);
    if (owners.length) continue;
    rows.push({
      id: hid('gap', e, 'owner'), subject: `${name(view, e)} ownership`, classification: 'open-question',
      baseline: { text: 'Unknown in visible evidence.', claimIds: [] }, target: { text: 'No owner specified in the target.', claimIds: [] },
      verdict: 'Open question: no owner in visible evidence does not mean the component is unowned.', nextAction: 'Ask the platform reviewer to name the owner; no team is invented.', unknowns: ['Owner'],
    });
  }
  rows.push(...configRows(view, baseline, B, tDecl, targetText, dueText), ...importRows(view, baseline, B, tDecl, targetText, dueText));
  return rows.sort(byKey((r) => `${order(r.classification)}|${r.subject}`));
}

/** A path glob: `*` within one segment, `**` followed by `/` any number of segments, a trailing `**` anything below. */
export const globRegExp = (g: string) =>
  new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*$|\*/g, (m) => (m === '*' ? '[^/]*' : m === '**' ? '.*' : '(?:[^/]+/)*'))}$`);

/**
 * Configuration rules (#92): each baseline file a rule's path matches, against the configuration facts read
 * from it. A file is compared only when a `config-read` claim says it was read in full; otherwise the row is
 * not comparable, never satisfied. Settings a `shares` rule names must all match.
 */
/** Repository paths of the files in a snapshot the view can see. */
export function snapshotFiles(view: Corpus, baseline: Snapshot): string[] {
  const inSnap = new Set(baseline.revisionIds);
  return view.revisions.filter((r) => inSnap.has(r.id)).flatMap((r) => {
    const id = findById(view.items, r.itemId)?.nativeId;
    return id ? [id.slice(id.indexOf(':') + 1)] : [];
  });
}

function configRows(view: Corpus, baseline: Snapshot, B: Claim[], tDecl: Claim[], targetText: (k: Claim) => string, dueText: (k: Claim) => string): GapRow[] {
  const files = snapshotFiles(view, baseline);
  const bySubject = Map.groupBy(B, (k) => k.subject);
  const rows: GapRow[] = [];
  const unknowns = ['Whether a build or runtime uses this configuration is not checked'];
  for (const rule of tDecl.filter((k) => k.predicate === 'declares-key' || k.predicate === 'shares')) {
    const glob = rule.subject.slice('path:'.length), re = globRegExp(glob);
    const settings = Object.entries(rule.attrs).filter(([s]) => s === 'singleton' || s === 'eager' || s === 'import').sort();
    const what = rule.predicate === 'shares' ? `shares ${rule.object} with ${settings.map(([s, v]) => `${s}: ${v}`).join(', ')}` : `declares ${rule.object}`;
    const target = { text: `${glob} ${what}, per ${targetText(rule)}.`, claimIds: [rule.id] };
    const matched = files.filter((f) => re.test(f)).sort();
    if (!matched.length) {
      rows.push({
        id: hid('gap', rule.id, 'config'), subject: `${glob} ${what}`, classification: 'not-comparable',
        baseline: { text: 'No file in visible baseline evidence matches this path.', claimIds: [] }, target,
        verdict: 'Unknown: no visible file to compare; this does not show the files are absent.', nextAction: 'Check the path in the rule against the baseline repository.', unknowns,
      });
      continue;
    }
    for (const file of matched) {
      const facts = bySubject.get(`path:${file}`) ?? [];
      const read = facts.find((k) => k.predicate === 'config-read');
      const row = (classification: GapClass, baseline: GapRow['baseline'], verdict: string, nextAction: string): GapRow =>
        ({ id: hid('gap', rule.id, file), subject: `${file} ${what}`, classification, baseline, target, verdict, nextAction, unknowns });
      if (read?.attrs.outcome !== 'read') {
        rows.push(row('not-comparable', read ? { text: `The file could not be read: ${read.attrs.reason}.`, claimIds: [read.id] } : { text: 'No configuration facts for this file in visible evidence.', claimIds: [] },
          'Unknown: the rule is neither confirmed nor refuted for this file.', 'Check the file by hand at the baseline commit.'));
        continue;
      }
      const fact = facts.find((k) => k.predicate === rule.predicate && k.object === rule.object);
      if (!fact) {
        rows.push(row('added-to-target', { text: `Read in full; it does not ${rule.predicate === 'shares' ? `share ${rule.object}` : `declare ${rule.object}`}.`, claimIds: [read.id] },
          `Not satisfied in source. ${dueText(rule)}`, 'Ask the owner of the file whether the rule applies to it, then change the file or the rule.'));
        continue;
      }
      const unmet = settings.filter(([s, v]) => fact.attrs[s] !== v).map(([s, v]) => `${s}: ${v} (source: ${fact.attrs[s] ?? 'not set'})`);
      rows.push(unmet.length
        ? row('changed', { text: `Shares ${rule.object} without ${unmet.join(', ')}.`, claimIds: [fact.id] }, `Partly satisfied in source. ${dueText(rule)}`, 'Ask the owner of the file whether the rule applies to it, then change the file or the rule.')
        : row('retained', { text: `${rule.predicate === 'shares' ? `Shares ${rule.object}` : `Declares ${rule.object}`} in source.`, claimIds: [fact.id] }, 'Source satisfies the rule.', 'None in source; whether the build uses this file is not checked.'));
    }
  }
  return rows;
}
/**
 * Import rules (#126): `<from> does not import <to>`. One `changed` row per import that breaks the rule, citing it.
 * With none, one `retained` row citing the matching files whose imports were read in full, and one `not-comparable`
 * row for matching files read only in part or not at all. Rows stay bounded: never one per clean file.
 */
export function importRows(view: Corpus, baseline: Snapshot, B: Claim[], tDecl: Claim[], targetText: (k: Claim) => string, dueText: (k: Claim) => string): GapRow[] {
  const rules = tDecl.filter((k) => IMPORT_RULES.has(k.predicate));
  if (!rules.length) return [];
  const allFiles = snapshotFiles(view, baseline);
  const path = (id: string) => id.slice(id.indexOf(':') + 1); // a repository path, or a package for `imports-package`
  // By file, target and kind, never by claim ID (which follows the commit): cited imports, cycles, paths and each
  // result's primary location stay the same while the code does.
  const site = (k: Claim) => `${k.subject}\0${k.object}\0${k.attrs.kind ?? ''}`, bySite = (a: Claim, b: Claim) => (site(a) < site(b) ? -1 : site(a) > site(b) ? 1 : 0);
  const allImports = B.filter((k) => k.predicate === 'imports').sort(bySite), allPackages = B.filter((k) => k.predicate === 'imports-package').sort(bySite);
  const reads = new Map(B.filter((k) => k.predicate === 'imports-read').map((k) => [path(k.subject), k]));
  // #216: walking up from a file, the first package.json that declares a package decides; the claim citing its
  // devDependencies line when that is the only section listing it there. Built-ins are never dependencies.
  const manifests = Map.groupBy(B.filter((k) => k.predicate === 'declares-key' && /(^|\/)package\.json$/.test(path(k.subject))
    && /^(dev|peer|optional)?[dD]ependencies\./.test(k.object)), (k) => path(k.subject));
  const devOnly = (file: string, spec: string): Claim | undefined => {
    if (spec.startsWith('node:')) return undefined;
    const name = pkgOf(spec), dirs = file.split('/').slice(0, -1);
    for (let i = dirs.length; i >= 0; i--) {
      const keys = manifests.get([...dirs.slice(0, i), 'package.json'].join('/'))?.filter((k) => k.object.slice(k.object.indexOf('.') + 1) === name);
      if (keys?.length) return keys.every((k) => k.object.startsWith('devDependencies.')) ? keys[0] : undefined;
    }
    return undefined;
  };
  const unknowns = ['Imports Proofmesh did not resolve, and code loaded without an import, are not checked'];
  const rows: GapRow[] = [];
  for (const rule of rules) {
    const { what: stated, held, inScope, breaks, governed, group } = importRule(rule, devOnly);
    // #214: an ignored file takes no part: not as an importer, a target, a file read in part, or a step of a walk.
    const ignored = rule.attrs.ignore ? globs(rule.attrs.ignore).map(globRegExp) : [], keep = (f: string) => !ignored.some((re) => re.test(f));
    const what = rule.attrs.ignore ? `${stated}, ignoring ${rule.attrs.ignore}` : stated;
    const files = allFiles.filter(keep), imports = allImports.filter((k) => keep(path(k.subject)) && keep(path(k.object))), packages = allPackages.filter((k) => keep(path(k.subject)));
    const target = { text: `${what}, per ${targetText(rule)}.`, claimIds: [rule.id] };
    const row = (key: string, subject: string, classification: GapClass, baseline: GapRow['baseline'], verdict: string, nextAction: string): GapRow =>
      ({ id: hid('gap', rule.id, key), subject, classification, baseline, target, verdict, nextAction, unknowns });
    // A file whose language has no imports takes no part (#176); one no adapter read stays unknown, except as a
    // possible importer for an inbound allowlist or an entry point, where only files an adapter read count.
    const matched = files.filter((f) => inScope(f) && reads.get(f)?.attrs.outcome !== 'none' && ((rule.predicate !== 'allows-importers' && rule.predicate !== 'entry-point') || reads.has(f))).sort();
    // One retained row over the files read in full when nothing breaks the rule, one not-comparable row for the rest.
    const pushHeldAndOpen = (anyBroken: boolean, over = matched) => {
      const full = over.filter((f) => reads.get(f)?.attrs.outcome === 'read');
      const open = over.filter((f) => reads.get(f)?.attrs.outcome !== 'read');
      if (!anyBroken && full.length) {
        rows.push(row('held', what, 'retained', { text: `${held}, among ${full.length} read in full.`, claimIds: full.map((f) => reads.get(f)!.id) },
          'Source satisfies the rule in the files read in full.', 'None in source for these files.'));
      }
      if (open.length) {
        const shown = open.slice(0, 5).join(', ') + (open.length > 5 ? ` and ${open.length - 5} more` : '');
        rows.push(row('open', `${what}: files not read in full`, 'not-comparable',
          { text: `${open.length} matching ${open.length === 1 ? 'file was' : 'files were'} not read in full for imports (${shown}).`, claimIds: open.flatMap((f) => reads.get(f)?.id ?? []) },
          'Unknown: the rule is neither confirmed nor refuted for these files.', 'Check these files by hand at the baseline commit.'));
      }
    };
    if (!matched.length || (governed && !files.some(governed))) {
      rows.push(row('none', what, 'not-comparable', { text: 'No file in visible baseline evidence matches this path.', claimIds: [] },
        'Unknown: no visible file to compare; this does not show the files are absent.', 'Check the path in the rule against the baseline repository.'));
      continue;
    }
    if (rule.predicate === 'forbids-reach') {
      // #168: a breadth-first walk over imports from each matching file. A path to the object is one row citing one
      // import per hop. "Holds" rests on every file reached, so one read only in part keeps the rule open.
      const toRe = globRegExp(rule.object), next = Map.groupBy(imports, (k) => path(k.subject)), reached = new Set(matched), found: Claim[][] = [];
      // shortcut: one walk per matching file, O(files × imports); share one reverse walk from the object if a large repository is slow.
      for (const start of matched) {
        const via = new Map<string, Claim>(), queue = [start], seen = new Set(queue);
        for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
          if (f !== start && toRe.test(f)) {
            const hops: Claim[] = []; for (let at = f; at !== start; at = path(via.get(at)!.subject)) hops.unshift(via.get(at)!);
            found.push(hops); break;
          }
          for (const k of next.get(f) ?? []) { const t = path(k.object); if (!seen.has(t)) { seen.add(t); via.set(t, k); queue.push(t); reached.add(t); } }
        }
      }
      for (const hops of found.slice(0, MAX_PATHS)) {
        const a = path(hops[0].subject), b = path(hops.at(-1)!.object);
        rows.push(row(`reach:${a}`, `${a} reaches ${b}`, 'changed',
          { text: `Reaches ${b} through ${hops.length} ${hops.length === 1 ? 'import' : 'imports'}: ${hops.map((k) => `${path(k.subject)} imports ${path(k.object)}`).join('; ')}.`, claimIds: hops.map((k) => k.id) },
          `Not satisfied in source. ${dueText(rule)}`, 'Ask the owners along the path which import to remove or invert, then remove it or change the rule.'));
      }
      if (found.length > MAX_PATHS) rows.push(row('more', `${what}: more paths`, 'not-comparable', { text: `${found.length - MAX_PATHS} more files reach it; they are not listed.`, claimIds: [] }, 'Unknown beyond the listed paths.', 'Remove the listed paths and check again.'));
      const inSnap = new Set(files);
      pushHeldAndOpen(found.length > 0, [...reached].filter((f) => inSnap.has(f) && reads.get(f)?.attrs.outcome !== 'none').sort());
      continue;
    }
    if (rule.predicate === 'acyclic') {
      // #149: a cycle between modules is one row citing one import per edge; at most MAX_CYCLES rows, then a count.
      const moduleOf = moduleIn(rule.subject.slice('path:'.length));
      const edges = new Map<string, Claim>(), weight = new Map<string, number>();
      for (const k of imports) {
        const a = moduleOf(path(k.subject)), b = moduleOf(path(k.object)), e = `${a}\0${b}`;
        if (!a || !b || a === b) continue;
        if (!edges.has(e)) edges.set(e, k);
        weight.set(e, (weight.get(e) ?? 0) + 1);
      }
      const cycles = stronglyConnected([...edges.keys()].map((e) => e.split('\0') as [string, string])).filter((c) => c.length > 1);
      for (const c of cycles.slice(0, MAX_CYCLES)) {
        const inC = new Set(c), cited = [...edges].filter(([e]) => e.split('\0').every((m) => inC.has(m))).map(([, k]) => k);
        rows.push(row(`cycle:${c.join(',')}`, `import cycle among ${c.join(', ')}`, 'changed',
          { text: `${c.length} modules import each other in a cycle: ${cited.map((k) => `${path(k.subject)} imports ${path(k.object)}`).join('; ')}.`, claimIds: cited.map((k) => k.id) },
          `Not satisfied in source. ${dueText(rule)}`, `${cuts(inC, weight)} Ask the owners of these modules which import to invert or move, then remove the cycle or change the rule.`));
      }
      if (cycles.length > MAX_CYCLES) rows.push(row('more', `${what}: more cycles`, 'not-comparable', { text: `${cycles.length - MAX_CYCLES} more cycles are not listed.`, claimIds: [] }, 'Unknown beyond the listed cycles.', 'Remove the listed cycles and check again.'));
      pushHeldAndOpen(cycles.length > 0);
      continue;
    }
    // #178: one row per importing file and target group (a module, a layer, or the rule's object), citing each import:
    // bounded by files, not imports, and a new file or a new target module is still a new row for the ratchet.
    const broken = (['forbids-package', 'allows-packages', 'forbids-dev-deps'].includes(rule.predicate) ? packages : imports).filter((k) => breaks(path(k.subject), path(k.object), k.attrs.kind));
    const dev = (k: Claim) => (rule.predicate === 'forbids-dev-deps' ? devOnly(path(k.subject), path(k.object)) : undefined);
    const imp = (k: Claim) => `${k.predicate === 'imports-package' ? 'package ' : ''}${path(k.object)} (${(k.attrs.kind ?? 'static').replace('_', '-')} import)${dev(k) ? `, only a devDependency in ${path(dev(k)!.subject)}` : ''}`;
    for (const [key, ks] of Map.groupBy(broken, (k) => `${path(k.subject)} imports ${group(path(k.object))}`)) {
      const cited = [...new Set(ks.flatMap((k) => [k.id, dev(k)?.id ?? []].flat()))];
      rows.push(row(key, key, 'changed', { text: ks.length === 1 ? `Imports ${imp(ks[0])}.` : `${ks.length} imports: ${ks.map(imp).join('; ')}.`, claimIds: cited },
        `Not satisfied in source. ${dueText(rule)}`, 'Ask the owner of the file whether the rule applies to it, then remove the imports or change the rule.'));
    }
    pushHeldAndOpen(broken.length > 0);
  }
  return rows;
}
const IMPORT_RULES = new Set(['forbids-import', 'forbids-package', 'allows-packages', 'forbids-dev-deps', 'forbids-reach', 'entry-point', 'allows-imports', 'allows-importers', 'independent', 'layers', 'acyclic']);
const MAX_CYCLES = 10, MAX_PATHS = 10;
/** For `dir/*`: the child of dir a file is under (the module), or undefined. */
export const moduleIn = (glob: string) => {
  const dirRe = globRegExp(glob.replace(/\/\*$/, ''));
  return (f: string) => { const parts = f.split('/'); for (let i = 1; i < parts.length; i++) if (dirRe.test(parts.slice(0, i).join('/'))) return i < parts.length - 1 ? parts.slice(0, i + 1).join('/') : undefined; return undefined; };
};
/**
 * #212: module edges whose removal ends a cycle, as a greedy estimate. Edges are kept from the heaviest (most imports)
 * down, ties by name, while they add no cycle; the rest are named. The true minimum (feedback arc set) is NP-hard.
 */
export function cuts(inC: Set<string>, weight: Map<string, number>): string {
  const es = [...weight].filter(([e]) => e.split('\0').every((m) => inC.has(m))).sort(([e1, w1], [e2, w2]) => w2 - w1 || (e1 < e2 ? -1 : e1 > e2 ? 1 : 0));
  const kept = new Map<string, string[]>(), cut: string[] = [];
  const reaches = (from: string, to: string) => {
    const seen = new Set([from]), queue = [from];
    for (let v = queue.shift(); v !== undefined; v = queue.shift()) {
      if (v === to) return true;
      for (const w of kept.get(v) ?? []) if (!seen.has(w)) { seen.add(w); queue.push(w); }
    }
    return false;
  };
  for (const [e, w] of es) {
    const [a, b] = e.split('\0');
    if (reaches(b, a)) cut.push(`${a} → ${b} (${w} ${w === 1 ? 'import' : 'imports'})`); else kept.set(a, [...(kept.get(a) ?? []), b]);
  }
  return `Removing ${cut.join(', ')} would end it (a greedy estimate, not the minimum).`;
}
/** Tarjan's strongly connected components, each sorted, in a stable order. */
function stronglyConnected(edges: [string, string][]): string[][] {
  const next = Map.groupBy(edges, ([a]) => a), index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], on = new Set<string>(), out: string[][] = [];
  const visit = (v: string) => {
    index.set(v, index.size); low.set(v, index.get(v)!); stack.push(v); on.add(v);
    for (const [, w] of next.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) { const c: string[] = []; let w; do { w = stack.pop()!; on.delete(w); c.push(w); } while (w !== v); out.push(c.sort()); }
  };
  for (const v of [...new Set(edges.flat())].sort()) if (!index.has(v)) visit(v);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
const globs = (list: string) => list.split(', ').filter(Boolean);
const pkgOf = (m: string) => m.split('/').slice(0, m.startsWith('@') ? 2 : 1).join('/'); // `lodash/fp` is `lodash`
/**
 * One import rule form (#126, #148) as: the files it governs, when an import from one repository file to another
 * breaks it, and how to say it holds. Forms follow import-linter and dependency-cruiser: forbidden, allowlist,
 * independence of siblings and layers.
 */
type ImportRule = { what: string; held: string; inScope: (f: string) => boolean; breaks: (from: string, to: string, kind?: string) => boolean; governed?: (f: string) => boolean; group: (to: string) => string };
function importRule(rule: Claim, devOnly: (file: string, spec: string) => Claim | undefined): ImportRule {
  const from = rule.subject.slice('path:'.length), fromRe = globRegExp(from);
  if (rule.predicate === 'allows-importers') {
    // Inbound (import-linter `protected`, ArchUnit `onlyBeAccessed`): only the listed paths, and the path itself, import it.
    const ok = globs(rule.object).map(globRegExp), allowed = (f: string) => fromRe.test(f) || ok.some((re) => re.test(f));
    return { what: `${from} is imported only by ${rule.object}`, held: `No file outside ${from} and ${rule.object} imports a file matching ${from}`, inScope: (f) => !allowed(f),
      breaks: (a, b) => fromRe.test(b) && !allowed(a), governed: (f) => fromRe.test(f), group: () => from };
  }
  if (rule.predicate === 'allows-imports') {
    // Imports inside the governed path itself are always allowed.
    const ok = globs(rule.object).map(globRegExp);
    return { what: `${from} may only import ${rule.object}`, held: `No file matching ${from} imports outside ${rule.object}`, inScope: (f) => fromRe.test(f),
      breaks: (a, b) => fromRe.test(a) && !fromRe.test(b) && !ok.some((re) => re.test(b)), group: () => `outside ${rule.object}` };
  }
  if (rule.predicate === 'entry-point') {
    // #167 (Tach interfaces, import-linter private_modules), at file level: from outside a module, only its entry file.
    const moduleOf = moduleIn(from), entry = rule.object;
    return { what: `each ${from} is imported only through its ${entry}`, held: `No file outside a module under ${from.replace(/\/\*$/, '')} imports past its ${entry}`, inScope: () => true,
      breaks: (a, b) => { const mb = moduleOf(b); return !!mb && moduleOf(a) !== mb && b !== `${mb}/${entry}`; }, governed: (f) => moduleOf(f) !== undefined, group: (b) => moduleOf(b) ?? b };
  }
  if (rule.predicate === 'forbids-reach') {
    return { what: `${from} does not reach ${rule.object}`, held: `No file matching ${from} reaches a file matching ${rule.object} through imports`, inScope: (f) => fromRe.test(f), breaks: () => false, group: () => rule.object };
  }
  if (rule.predicate === 'acyclic') {
    const moduleOf = moduleIn(from);
    return { what: `each ${from} is free of import cycles`, held: `No import cycle among the modules under ${from.replace(/\/\*$/, '')}`, inScope: (f) => moduleOf(f) !== undefined, breaks: () => false, group: (b) => b };
  }
  if (rule.predicate === 'independent') {
    // `dir/*`: each child of dir is a module; one module importing another breaks it (dependency-cruiser's $1).
    const dir = from.replace(/\/\*$/, ''), moduleOf = moduleIn(from);
    return { what: `each ${from} is independent`, held: `No module under ${dir} imports another`, inScope: (f) => moduleOf(f) !== undefined,
      breaks: (a, b) => { const ma = moduleOf(a), mb = moduleOf(b); return !!ma && !!mb && ma !== mb; }, group: (b) => moduleOf(b) ?? b };
  }
  if (rule.predicate === 'layers') {
    // Top to bottom: a layer may import those below it, never one above.
    const layers = globs(rule.object).map(globRegExp);
    const layerOf = (f: string) => layers.findIndex((re) => re.test(f));
    return { what: `layers, top to bottom: ${rule.object}`, held: 'No layer imports a layer above it', inScope: (f) => layerOf(f) >= 0,
      breaks: (a, b) => layerOf(a) >= 0 && layerOf(b) >= 0 && layerOf(a) > layerOf(b), group: (b) => globs(rule.object)[layerOf(b)] ?? b };
  }
  const typesOk = rule.attrs.except === 'type_only'; // #151: an import only of types does not break the rule
  if (rule.predicate === 'forbids-dev-deps') {
    return { what: `${from} does not import dev dependencies${typesOk ? ' except type-only imports' : ''}`, held: `No file matching ${from} imports a package declared only as a devDependency`,
      inScope: (f) => fromRe.test(f), breaks: (a, b, kind) => fromRe.test(a) && !!devOnly(a, b) && !(typesOk && kind === 'type_only'), group: () => 'dev dependencies' };
  }
  if (rule.predicate === 'forbids-package' || rule.predicate === 'allows-packages') {
    // #195, #207: a name matches the package and its subpaths (`lodash` matches `lodash/fp`); `*` is one segment (`@nestjs/*`).
    const pkgs = globs(rule.object).map(globRegExp);
    const named = (b: string) => pkgs.some((re) => re.test(b) || re.test(pkgOf(b))), except = typesOk ? ' except type-only imports' : '';
    if (rule.predicate === 'allows-packages') {
      return { what: `${from} may only import packages ${rule.object}${except}`, held: `No file matching ${from} imports a package outside ${rule.object}`,
        inScope: (f) => fromRe.test(f), breaks: (a, b, kind) => fromRe.test(a) && !named(b) && !(typesOk && kind === 'type_only'), group: () => `packages outside ${rule.object}` };
    }
    return { what: `${from} does not import package ${rule.object}${except}`, held: `No file matching ${from} imports package ${rule.object}`,
      inScope: (f) => fromRe.test(f), breaks: (a, b, kind) => fromRe.test(a) && named(b) && !(typesOk && kind === 'type_only'), group: () => rule.object };
  }
  const toRe = globRegExp(rule.object);
  return { what: `${from} does not import ${rule.object}${typesOk ? ' except type-only imports' : ''}`, held: `No file matching ${from} imports a file matching ${rule.object}`,
    inScope: (f) => fromRe.test(f), breaks: (a, b, kind) => fromRe.test(a) && toRe.test(b) && !(typesOk && kind === 'type_only'), group: () => rule.object };
}
const order = (c: GapClass) => ['changed', 'disputed', 'unresolved-omission', 'added-to-target', 'explicitly-retired', 'retained', 'not-comparable', 'open-question'].indexOf(c);

export interface ImpactPath { nodes: string[]; claimIds: string[]; owners: Record<string, string> }

/** Directed consumers of an entity on the visible subgraph, at most maxHops (≤2). */
export function impact(view: Corpus, entity: string, maxHops = 2): { subject: string; paths: ImpactPath[]; limitations: string[] } {
  const hops = Math.min(Math.max(maxHops, 1), 2);
  const ownerOf = (e: string) => {
    const o = view.claims.find((k) => k.predicate === 'owned_by' && k.subject === e);
    return o ? name(view, o.object) : 'unknown in visible evidence';
  };
  const paths = walkPaths(view, { entityId: entity, direction: 'in', maxHops: hops }).map((p) => ({
    nodes: p.nodes, claimIds: p.edges.map((e) => e.claimId), owners: Object.fromEntries(p.nodes.slice(1).map((n) => [n, ownerOf(n)])),
  }));
  return {
    subject: entity,
    paths: paths.filter((p) => p.nodes.every((n) => n.startsWith('component:') || n === entity)),
    limitations: [`Coverage is limited to evidence visible to the requester, within ${hops} hops.`, 'Static and declared evidence; runtime consumers are not observed.'],
  };
}

export interface Option {
  id: string; name: string; summary: string; benefits: string[]; costs: string[];
  prerequisites: string[]; validation: string[]; catalogRefs: string[];
}
export interface OptionSet { constraintsProvided: Record<string, string>; missingConstraints: string[]; recommendation: string; options: Option[] }

/**
 * Options for a changed interaction, named only from visible gap rows; no invented numbers.
 * With no changed interaction there is nothing to decide and no options are produced.
 */
export function interactionOptions(gaps: GapRow[], constraints: Record<string, string>): OptionSet {
  const g = gaps.find((r) => r.classification === 'changed' && r.interaction);
  if (!g) return { constraintsProvided: constraints, missingConstraints: [], recommendation: 'No changed interaction in visible evidence; no options to compare.', options: [] };
  const { from, to, via } = g.interaction!;
  const toAsync = (g.interaction!.targetStyle ?? '').startsWith('async');
  const ref = (id: string) => {
    const p = pattern(`unknot/${id}`);
    return p ? { benefits: p.benefits.slice(0, 3), costs: p.liabilities.slice(0, 3), ref: `${p.id}@${p.version}` } : { benefits: [], costs: [], ref: `unknot/${id} (not in catalog)` };
  };
  const needed = toAsync
    ? [`loss and duplication tolerance for ${from} to ${to} messages`, `${from} latency budget`, 'on-call capacity to operate a broker']
    : [`${from} latency budget`, `availability objective for ${from} when ${to} is degraded`];
  const missing = needed.filter((n) => !constraints[n]);
  const fb = ref('resilience.circuit-breaker'), to2 = ref('resilience.timeout-deadline-propagation');
  const options: Option[] = [
    { id: 'opt-no-change', name: `No change: keep the current ${from} to ${to} interaction and revise the target`, summary: 'Keep the current interaction; amend the target if its risk is acceptable.',
      benefits: ['No migration work or new infrastructure'], costs: [`Whatever the target was meant to fix about ${from} and ${to} remains`],
      prerequisites: ['Decision owners accept the current risk'], validation: [`Measure ${from} failures attributable to ${to}`], catalogRefs: [] },
    { id: 'opt-bounded-sync', name: `Bounded synchronous call from ${from} to ${to} with fallback`, summary: 'Keep a synchronous call; add deadlines and a circuit breaker with a defined degraded path.',
      benefits: [...to2.benefits, ...fb.benefits].slice(0, 3), costs: [...to2.costs, ...fb.costs].slice(0, 3),
      prerequisites: [`A degraded ${from} behavior the business accepts`], validation: [`Fault-inject ${to} latency and outage in the team's own test environment`], catalogRefs: [to2.ref, fb.ref] },
  ];
  if (toAsync) {
    const pub = ref('messaging.publish-subscribe'), outbox = ref('distributed.transactional-outbox'), idem = ref('distributed.idempotent-consumer');
    options.push({ id: 'opt-queue-outbox', name: `Publish ${via ?? 'the event'} from ${from} through a transactional outbox`, summary: `${from} records the event with its state change and publishes it; ${to} consumes idempotently.`,
      benefits: [...pub.benefits, ...outbox.benefits].slice(0, 3), costs: [...pub.costs, ...outbox.costs, ...idem.costs].slice(0, 3),
      prerequisites: ['An owned broker and on-call for it', `Idempotent consumption in ${to}`, 'Approved loss and duplication budget'],
      validation: ["Test redelivery and duplicate handling in the team's release process", `Measure backlog recovery after a ${to} outage`], catalogRefs: [pub.ref, outbox.ref, idem.ref] });
  }
  return {
    constraintsProvided: constraints, missingConstraints: missing,
    recommendation: missing.length ? 'Conditional: no option is preferred until the missing constraints are supplied.'
      : 'Compare options against the supplied constraints with the reviewers; this tool does not choose.',
    options,
  };
}
