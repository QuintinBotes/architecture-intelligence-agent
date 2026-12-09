// Builds the tenant's evidence corpus from sources. Ingestion stores everything the crawler may
// read; authorization happens per principal at query time (src/authz.ts).
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { dateStart, extractMarkdown, MD_PARSER } from './extract/adr.ts';
import { extractCommit, proofmeshBuild, type PmEvidence, type PmSnapshot } from './extract/proofmesh.ts';
import type { Claim, ClaimKind, Corpus, Entity, Revision, Snapshot, SourceItem, Span } from './model.ts';
import { commitInfo, listTree, readBlob, resolveCommit } from './sources/git.ts';
import { AUDIENCE_PARENT } from './authz.ts';
import { readWikiExport, type WikiVersion } from './sources/wiki-export.ts';
import { canonicalText, hid, sha256 } from './util.ts';

export const RULES_VERSION = 'rules1';

export interface Mappings {
  approvedBy: string; approvedAt: string;
  components: { id: string; name: string; aliases: string[]; paths: string[] }[];
  apis: { id: string; name: string; aliases: string[]; openapi: string; provider: string }[];
  events: { id: string; name: string; aliases: string[] }[];
}
export interface Scenario {
  asOf: string; concern: string;
  baseline: { label: string; instance: string; repo: string; ref: string; env: string };
  /** A wiki page version, or (#125) Git ADRs: `instance` the baseline's, `page` `<repo>:<directory>`, `version` the baseline ref or a commit. */
  target: { label: string; instance: string; page: string; version: number | string };
  impactSubject: string;
}
export interface GitSource {
  instance: string; repo: string; path: string; commits: string[];
  /** The source commit when `path` holds a local copy of exactly one (a materialized GitHub pin): revisions and the snapshot are recorded under it. */
  as?: string;
  /** A directory of Markdown decision records (#125): its accepted ones at each commit form one target snapshot. */
  adrs?: string;
}
/** The ADR directory a scenario's target names in its own baseline repository (#125), if it names one. */
export const adrDir = (s: Scenario): string | undefined =>
  s.target.instance === s.baseline.instance && s.target.page.startsWith(`${s.baseline.repo}:`) ? s.target.page.slice(s.baseline.repo.length + 1) : undefined;
export interface IngestInput {
  git: GitSource[];
  wikiExports: string[];
  mappings: Mappings;
  proofmeshDataDir: string;
  capturedAt: string; // pinned clock for reproducible runs
}
/** A run limitation; `about` is the id of the item, revision or snapshot it names, so only requesters who can see that record get it (#76). */
export interface Limitation { text: string; about?: string }
export interface IngestResult {
  corpus: Corpus;
  versions: Record<string, string>;
  limitations: Limitation[];
}
/** An ingest bound to the scenario a packet answers. */
export interface Ingest extends IngestResult { scenario: Scenario; baselineCommit: string }

const DECLARATIVE = new Set(['.yaml', '.yml', '.json', '.tf', '.toml']);
const mediaType = (p: string) =>
  ({ '.py': 'text/x-python', '.md': 'text/markdown', '.yaml': 'application/yaml', '.yml': 'application/yaml', '.json': 'application/json' } as Record<string, string>)[extname(p)] ?? 'text/plain';

/** Rule, parser and mapping versions every run records; Proofmesh adds its own when it runs. */
export const baseVersions = (m: Mappings): Record<string, string> => ({ rules: RULES_VERSION, markdown: MD_PARSER, mappings: `${m.approvedBy}@${m.approvedAt}` });

/** Corpus under construction, with entity and claim dedupe and reviewed alias resolution (R3). */
export type Builder = ReturnType<typeof builder>;
export function builder(m: Mappings) {
  const c: Corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };
  const entities = new Map<string, Entity>();
  const ent = (id: string, type: string, name: string) => {
    if (!entities.has(id)) entities.set(id, { id, type, name });
    return id;
  };
  const claimIds = new Set<string>();
  const addClaim = (cl: Omit<Claim, 'id'>): Claim => {
    const id = hid('k', cl.kind, cl.subject, cl.predicate, cl.object, cl.state, cl.env, cl.evidence, cl.premises);
    const full = { id, ...cl };
    if (!claimIds.has(id)) { claimIds.add(id); c.claims.push(full); }
    return full;
  };
  // Indexed, not scanned: a large repository has hundreds of thousands of spans and items (#77).
  const spanIds = new Set<string>();
  const addSpan = (s: Span) => { if (!spanIds.has(s.id)) { spanIds.add(s.id); c.spans.push(s); } };
  const itemIndex = new Map<string, SourceItem>();
  /** The item with this source identity, created by `make` the first time. */
  const itemFor = (instance: string, nativeId: string, make: () => SourceItem): SourceItem => {
    const k = `${instance}\0${nativeId}`;
    let it = itemIndex.get(k);
    if (!it) { it = make(); itemIndex.set(k, it); c.items.push(it); }
    return it;
  };

  // ---- Reviewed mappings: aliases, scoped to this tenant (R3) ----
  const alias = new Map<string, Set<string>>();
  const addAliases = (x: { id: string; name: string; aliases: string[] }) => { for (const a of [x.name, ...x.aliases]) alias.set(a.toLowerCase(), (alias.get(a.toLowerCase()) ?? new Set()).add(x.id)); };
  [...m.components, ...m.apis, ...m.events].forEach(addAliases);
  const typeOf = (id: string) => id.split(':')[0];
  const idsOf = (name: string) => [...(alias.get(name.toLowerCase()) ?? [])].sort();
  const resolveName = (name: string): string => {
    const ids = idsOf(name);
    // A name two reviewed mappings claim is given to neither; it names its candidates and needs review.
    if (ids.length > 1) return ent(`ambiguous:${ids.join('|')}`, 'ambiguous', name);
    const id = ids[0];
    if (id) return ent(id, typeOf(id), [...m.components, ...m.apis, ...m.events].find((x) => x.id === id)!.name);
    // Unknown names stay unresolved rather than merged with a similar entity.
    return ent(`unresolved:${name}`, 'unresolved', name);
  };
  return { c, entities, ent, addClaim, addSpan, itemFor, resolveName, idsOf, addAliases };
}

/** A Git path is an item; its identity is revision-local (renames are reviewed links, not identity). */
export const fileItem = (instance: string, repo: string, path: string): SourceItem =>
  ({ id: hid('item', instance, `${repo}:${path}`), instance, nativeId: `${repo}:${path}`, kind: 'file', parents: [`repo:${repo}`], lifecycle: 'active', currentRevision: null });
export const fileRevision = (item: SourceItem, commit: string, authoredAt: string, bytes: Uint8Array, capturedAt: string): Revision => {
  const [repo, path] = [item.nativeId.slice(0, item.nativeId.indexOf(':')), item.nativeId.slice(item.nativeId.indexOf(':') + 1)];
  return {
    id: hid('rev', item.instance, item.nativeId, commit), itemId: item.id, nativeRevision: commit,
    capturedAt, authoredAt, mediaType: mediaType(path),
    bodyDigest: sha256(bytes), parserVersion: 'git-blob1', classification: 'internal',
    sourceLocator: `resolver:${item.instance}/${repo}/${commit}/${path}`, coverage: 'supported', title: path,
  };
};

export function ingest(input: IngestInput): IngestResult {
  // Catalog entries extend the reviewed mapping as commits are read (SC-001); the caller's copy is not changed.
  const m: Mappings = { ...input.mappings, components: [...input.mappings.components], apis: [...input.mappings.apis] };
  const b = builder(m);
  const { c, ent, addClaim } = b;
  const limitations: Limitation[] = [];
  const limit = (text: string, about?: string) => limitations.push(about ? { text, about } : { text });
  let snapId = ''; // the snapshot of the commit being read: scopes limitations about files it did not read
  const versions = baseVersions(input.mappings);
  const componentOfPath = (p: string) => m.components.find((x) => x.paths.some((pre) => p.startsWith(pre)));

  // ---- Git sources: inert blob reads at pinned commits; Proofmesh for code facts ----
  for (const src of input.git) {
    for (const ref of src.commits) {
      const commit = resolveCommit(src.path, ref);
      const native = src.as ?? commit;
      const info = commitInfo(src.path, commit);
      const revByPath = new Map<string, { rev: Revision; text: string; bytes: Buffer }>();
      snapId = hid('snap', src.instance, src.repo, native);
      for (const entry of listTree(src.path, commit)) {
        const bytes = readBlob(src.path, entry.blob, entry.size);
        const nativeId = `${src.repo}:${entry.path}`;
        const item = b.itemFor(src.instance, nativeId, () => fileItem(src.instance, src.repo, entry.path));
        if (!bytes) { limit(`${entry.path}@${native.slice(0, 12)} exceeds the size cap and was not read`, snapId); continue; }
        let text: string;
        try { text = canonicalText(bytes); } catch { limit(`${entry.path}@${native.slice(0, 12)} is not UTF-8 text and was not read`, snapId); continue; }
        const rev = fileRevision(item, native, info.authoredAt, bytes, input.capturedAt);
        c.revisions.push(rev);
        item.currentRevision = rev.id; // last pinned commit wins
        revByPath.set(entry.path, { rev, text, bytes });
      }
      c.snapshots.push({
        id: snapId, scope: `${src.instance}/${src.repo}`, state: 'current',
        effectiveAt: info.authoredAt, revisionIds: [...revByPath.values()].map((r) => r.rev.id).sort(), label: `${src.repo}@${native.slice(0, 12)}`,
      });

      // Decision records kept with the code (#125): md2 over each Markdown file under the directory, on the same
      // file revisions and grants; every accepted, unsuperseded one at this commit is part of one target snapshot.
      if (src.adrs) {
        const dir = src.adrs.replace(/\/+$/, '');
        const formed: string[] = [];
        for (const [path, r] of [...revByPath].sort(([a], [b]) => (a < b ? -1 : 1))) {
          if (!path.startsWith(`${dir}/`) || !path.endsWith('.md')) continue;
          const md = extractMarkdown(r.text, b.idsOf);
          const res = addMarkdownClaims(b, r.rev, r.text, md, `${src.repo}:${path}`);
          limitations.push(...res.skipped);
          if (res.skipped.length) r.rev.coverage = 'partial';
          if (res.formsTarget) formed.push(r.rev.id);
        }
        if (formed.length) c.snapshots.push({
          id: hid('snap', src.instance, src.repo, dir, native, 'adrs'), scope: `${src.instance}/${src.repo}:${dir}`, state: 'target',
          effectiveAt: info.authoredAt, revisionIds: formed.sort(), label: `${src.repo}:${dir} decision records v${native}`,
        });
      }

      const pm = extractCommit(src.path, commit, input.proofmeshDataDir, src.repo);
      versions.proofmesh = `build ${proofmeshBuild()}, store ${pm.storeFormat}, export ${pm.exportSchema}, adapters ${pm.adapters.map((a) => `${a.id}@${a.version}`).sort().join(' ')}`;
      importProofmesh(pm, revByPath);
      for (const cv of pm.coverage) {
        const r = revByPath.get(cv.path);
        limit(`${cv.path}@${native.slice(0, 12)}: partial coverage (${cv.reason}: ${cv.detail})`, r?.rev.id ?? snapId);
        if (r) r.rev.coverage = 'partial';
      }
    }
  }

  function spanFor(ev: PmEvidence, revByPath: Map<string, { rev: Revision; text: string; bytes: Buffer }>): Span | null {
    const r = revByPath.get(ev.path);
    // The extractor's blob hash must equal our own digest of the bytes we read.
    if (!r || `sha256:${ev.objectHash}` !== r.rev.bodyDigest) {
      if (r) r.rev.coverage = 'partial'; // its code facts are incomplete (#68)
      limit(`Extractor evidence for ${ev.path} did not match the pinned blob and was dropped`, r?.rev.id ?? snapId);
      return null;
    }
    const quote = r.bytes.subarray(ev.startByte, ev.endByte);
    const span: Span = {
      id: hid('span', r.rev.id, ev.startLine, ev.endLine, ev.startByte, ev.endByte),
      revisionId: r.rev.id, selector: { lines: [ev.startLine, ev.endLine], bytes: [ev.startByte, ev.endByte] },
      quoteDigest: sha256(quote), sourceLocator: `${r.rev.sourceLocator}#L${ev.startLine}-L${ev.endLine}`,
    };
    b.addSpan(span);
    return span;
  }

  /** The whole file as a span: what a configuration read cites when no fact came from the file (proofmesh#1068). */
  function fileSpan(path: string, revByPath: Map<string, { rev: Revision; text: string; bytes: Buffer }>): Span | null {
    const r = revByPath.get(path);
    if (!r) return null;
    const lines = Math.max(1, r.text.split('\n').length - (r.text.endsWith('\n') ? 1 : 0));
    const span: Span = {
      id: hid('span', r.rev.id, 1, lines, 0, r.bytes.length), revisionId: r.rev.id, selector: { lines: [1, lines], bytes: [0, r.bytes.length] },
      quoteDigest: sha256(r.bytes), sourceLocator: `${r.rev.sourceLocator}#L1-L${lines}`,
    };
    b.addSpan(span);
    return span;
  }

  function importProofmesh(pm: PmSnapshot, revByPath: Map<string, { rev: Revision; text: string; bytes: Buffer }>) {
    const codeId = (s: { path: string; qualifiedName: string; kind: string }) =>
      s.kind === 'endpoint' ? ent(`endpoint:${s.qualifiedName}`, 'endpoint', s.qualifiedName) : ent(`code:${s.path}#${s.qualifiedName}`, s.kind, s.qualifiedName);
    const kindOf = (origin: string, path: string): ClaimKind =>
      origin === 'contract_match' || origin === 'model_hypothesis' ? 'inferred'
        : origin === 'documentation' || origin === 'human_assertion' || DECLARATIVE.has(extname(path)) ? 'declared' : 'observed';
    const tool = (a: string, v: string) => `proofmesh:${a}@${v}`;

    // Backstage catalog entries (proofmesh#903). A ref two entries declare is not merged: each entry keeps its own claims.
    const CATALOG_REF = /^(component|api|system|resource|group):([^/]+)\/(.+)$/;
    const declaredBy = new Map<string, string[]>();
    for (const s of pm.symbols) if (CATALOG_REF.test(s.qualifiedName)) declaredBy.set(s.qualifiedName, [...(declaredBy.get(s.qualifiedName) ?? []), s.path]);
    for (const [ref, paths] of declaredBy) if (paths.length > 1) limit(`Catalog entity ${ref} is declared by ${paths.length} entries (${paths.sort().join(', ')}); review required, not merged`, snapId);
    // A ref `kind:namespace/name` becomes the id the reviewed mapping and ADRs use; a group is a team.
    const catalogId = (ref: string) => {
      const [, kind, ns, name] = CATALOG_REF.exec(ref)!;
      return `${kind === 'group' ? 'team' : kind}:${ns === 'default' ? '' : `${ns}/`}${name}`;
    };
    const catalogEnt = (ref: string) => {
      const id = catalogId(ref);
      return ent(id, id.split(':')[0], [...m.components, ...m.apis].find((x) => x.id === id)?.name ?? CATALOG_REF.exec(ref)![3]);
    };
    // SC-001: a catalog Component or API no reviewed mapping names becomes one. Its display name is its title, else its
    // name; a Component's location is its code path, an API's linked definition is its OpenAPI file. A shared ref maps nothing.
    const linked = (rule: string, relation?: string) => pm.facts.filter((f) => f.detail.rule === rule && (!relation || f.detail.relation === relation));
    const definition = new Map(linked('backstage_definition').flatMap((f) => (f.targetFile ? [[f.source.qualifiedName, f.targetFile] as const] : [])));
    const provider = new Map(linked('backstage_relation', 'providesApis').flatMap((f) => (f.target ? [[f.target.qualifiedName, f.source.qualifiedName] as const] : [])));
    for (const s of pm.symbols) {
      const [, kind, , name] = CATALOG_REF.exec(s.qualifiedName) ?? [];
      if ((kind !== 'component' && kind !== 'api') || declaredBy.get(s.qualifiedName)!.length > 1) continue;
      const id = catalogId(s.qualifiedName);
      if ([...m.components, ...m.apis].some((x) => x.id === id)) continue; // the reviewed mapping wins
      const sig = signatureFields(s.signature ?? '');
      const title = sig.title;
      const x = { id, name: title ?? name, aliases: title ? [name, title] : [name] };
      if (kind === 'api') m.apis.push({ ...x, openapi: definition.get(s.qualifiedName) ?? '', provider: provider.has(s.qualifiedName) ? catalogId(provider.get(s.qualifiedName)!) : '' });
      else {
        const loc = sig.location;
        // Only a path inside the repository; '.' (the whole repository) and a URL annotation attribute no code.
        const inRepo = loc && loc !== '.' && !loc.includes(':') && !loc.split('/').includes('..');
        m.components.push({ ...x, paths: inRepo ? [`${loc}/`] : [] });
      }
      b.addAliases(x);
    }

    // Declared endpoints in OpenAPI files belong to the API the mapping names for that file.
    const exposesByEndpoint = new Map<string, Claim>();
    for (const s of pm.symbols) {
      const api = m.apis.find((a) => a.openapi === s.path);
      if (s.kind !== 'endpoint' || !api) continue;
      const span = spanFor(s.evidence, revByPath);
      if (!span) continue;
      const cl = addClaim({
        kind: 'declared', subject: ent(api.id, 'api', api.name), predicate: 'exposes', object: codeId(s), state: 'current', env: 'source-only',
        validFrom: null, validTo: null, evidence: [span.id], premises: [], limitations: ['Declared contract; serving it in any environment is unverified'],
        attrs: { mapping: 'openapi-file' }, createdBy: tool(s.evidence.extractor, s.evidence.extractorVersion),
      });
      exposesByEndpoint.set(s.qualifiedName, cl);
    }

    // A literal Terraform resource block is declared infrastructure; its address is `type.name` and a type holds no dot.
    for (const s of pm.symbols) {
      if (s.kind !== 'resource' || !s.path.endsWith('.tf')) continue;
      const span = spanFor(s.evidence, revByPath);
      if (span) addClaim({
        kind: 'declared', subject: codeId(s), predicate: 'resource_type', object: s.name.split('.')[0], state: 'current', env: 'source-only',
        validFrom: null, validTo: null, evidence: [span.id], premises: [],
        limitations: ['Declared infrastructure, not planned or applied: whether it exists in any environment is unknown'],
        attrs: { rule: 'terraform_resource' }, createdBy: tool(s.evidence.extractor, s.evidence.extractorVersion),
      });
    }

    const CATALOG_PREDICATE: Record<string, string> = { owner: 'owned_by', providesApis: 'provides' };

    const calls: { cl: Claim; endpoint: string; from: string }[] = [];
    const matches: { cl: Claim; handlerPath: string; caller: string }[] = [];
    for (const f of pm.facts) {
      const relation = f.detail.rule === 'backstage_relation' ? CATALOG_PREDICATE[f.detail.relation] : undefined;
      // consumesApis, dependsOn and API definition links are not imported.
      if (f.detail.rule?.startsWith('backstage_') && !relation) continue;
      const shared = relation && declaredBy.get(f.source.qualifiedName)!.length > 1;
      // A contract match also cites the declaration it matched, which is what names the target.
      const evs = f.origin === 'contract_match' && f.target ? [...f.evidence, f.target.evidence] : f.evidence;
      const spans = evs.map((e) => spanFor(e, revByPath)).filter((s): s is Span => !!s);
      if (!spans.length) continue;
      // A manifest's workload is deployment intent whatever its file type; runtime evidence alone can say it runs.
      const intent = f.source.kind === 'workload';
      const kind = intent ? 'declared' : kindOf(f.origin, f.evidence[0].path);
      const lim: string[] = [];
      // The manifest's namespace is the environment it declares (proofmesh#927); none written, none assumed.
      const env = intent && f.detail.namespace ? String(f.detail.namespace) : 'source-only';
      if (intent) lim.push(`Declared deployment intent from a manifest, not an observed deployment; ${env === 'source-only' ? 'the manifest declares no namespace, so no environment' : 'environment is the namespace the manifest declares'}`);
      if (kind === 'observed') lim.push('Static source evidence: production behavior unknown');
      if (f.resolution === 'ambiguous') lim.push(`Ambiguous target: ${f.candidates.length} candidates; requires review`);
      if (shared) lim.push('Catalog name declared by more than one entry; review required, not merged');
      const object = relation && f.resolution !== 'ambiguous' ? catalogEnt(f.detail.ref) : f.target ? codeId(f.target) : f.resolution === 'ambiguous'
        ? ent(`ambiguous:${f.candidates.map((x) => x.qualifiedName).join('|')}`, 'ambiguous', 'ambiguous target') : String(f.detail.image ?? f.detail.callee ?? 'external');
      const cl = addClaim({
        kind, subject: relation && !shared ? catalogEnt(f.source.qualifiedName) : codeId(f.source), predicate: relation ?? f.type, object, state: 'current', env,
        validFrom: null, validTo: null, evidence: spans.map((s) => s.id).sort(), premises: [], limitations: lim,
        attrs: Object.fromEntries(Object.entries({ ...f.detail, origin: f.origin, resolution: f.resolution, ...(intent ? { intent: 'deployment' } : {}) }).map(([k, v]) => [k, String(v)])),
        createdBy: tool(f.adapter, f.adapterVersion),
      });
      if (f.type === 'dispatches_to' && f.detail.rule === 'http_client' && f.target) calls.push({ cl, endpoint: f.target.qualifiedName, from: f.source.path });
      if (f.type === 'dispatches_to' && f.origin === 'contract_match' && f.target) matches.push({ cl, handlerPath: f.target.path, caller: f.source.path });
    }

    // Configuration facts (#92, specs/018): per file a configuration reader considered, a `config-read` citing what
    // was read (the whole file when nothing was), then a `declares-key` per package.json key and a `shares` per
    // module-federation shared entry. A file read in part or not at all, by Proofmesh's own status, is unreadable.
    const PREDICATE: Record<string, string> = { 'package.json': 'declares-key', 'module-federation': 'shares' };
    const configFacts = Map.groupBy(pm.config.filter((f) => PREDICATE[f.module]), (f) => f.path);
    for (const status of pm.configReads) {
      const path = status.path, facts = configFacts.get(path) ?? [];
      const subject = ent(`path:${path}`, 'path', path), kind = kindOf('configuration_adapter', path);
      const limitations = kind === 'observed' ? ['Static source evidence: production behavior unknown'] : [];
      const read: string[] = [];
      let dropped = 0;
      for (const f of facts) {
        const spans = f.evidence.map((e) => spanFor(e, revByPath)).filter((s): s is Span => !!s);
        if (spans.length < f.evidence.length) dropped++;
        if (!spans.length) continue;
        read.push(...spans.map((s) => s.id));
        addClaim({
          kind, subject, predicate: PREDICATE[f.module], object: f.name, state: 'current', env: 'source-only',
          validFrom: null, validTo: null, evidence: spans.map((s) => s.id).sort(), premises: [], limitations,
          attrs: { ...f.detail, origin: 'configuration_adapter', resolution: 'resolved_external' }, createdBy: tool(f.adapter, f.adapterVersion),
        });
      }
      // Evidence that did not match the pinned blob leaves the file unread here, never read in full.
      const reason = status.status === 'partial' ? `Proofmesh read it only in part (${status.reason})` : status.status === 'failed' ? `Proofmesh could not read it (${status.reason})`
        : dropped ? 'Proofmesh read it only in part (its evidence did not match the pinned blob)' : null;
      const cited = read.length ? [...new Set(read)].sort() : [fileSpan(path, revByPath)?.id ?? []].flat();
      if (cited.length) addClaim({
        kind, subject, predicate: 'config-read', object: reason ? 'unreadable' : 'read', state: 'current', env: 'source-only',
        validFrom: null, validTo: null, evidence: cited, premises: [], limitations,
        attrs: reason ? { outcome: 'unreadable', reason } : { outcome: 'read' },
        createdBy: facts[0] ? tool(facts[0].adapter, facts[0].adapterVersion) : 'proofmesh',
      });
    }

    // Import facts (#126): an `imports` claim per import of a repository file, citing the import, and per file an
    // adapter read an `imports-read`: every import (`read`), only some (`partial`) or a file with none (`none`, #176).
    for (const f of pm.imports) {
      const spans = f.evidence.map((e) => spanFor(e, revByPath)).filter((x): x is Span => !!x);
      if (spans.length < f.evidence.length || !spans.length) continue; // unpinned evidence is no fact; the file's read below turns partial
      addClaim({
        kind: 'observed', subject: ent(`path:${f.path}`, 'path', f.path), predicate: 'imports', object: ent(`path:${f.target}`, 'path', f.target),
        state: 'current', env: 'source-only', validFrom: null, validTo: null, evidence: spans.map((x) => x.id).sort(), premises: [],
        limitations: ['Static source evidence: production behavior unknown'], attrs: { kind: f.kind }, createdBy: tool(f.adapter, f.adapterVersion),
      });
    }
    const unpinned = new Set(pm.imports.filter((f) => f.evidence.some((e) => !spanFor(e, revByPath))).map((f) => f.path));
    for (const r of pm.importReads) {
      const span = fileSpan(r.path, revByPath);
      if (!span) continue;
      // #176: `none` is a file whose adapter finds no imports in its language; it neither holds nor breaks a rule.
      const outcome = r.status === 'unsupported' ? 'none' : r.status !== 'complete' || unpinned.has(r.path) ? 'partial' : 'read';
      addClaim({
        kind: kindOf('import_adapter', r.path), subject: ent(`path:${r.path}`, 'path', r.path), predicate: 'imports-read', object: outcome,
        state: 'current', env: 'source-only', validFrom: null, validTo: null, evidence: [span.id], premises: [], limitations: [],
        attrs: { outcome, ...(outcome === 'partial' ? { reason: unpinned.has(r.path) ? 'an import\'s evidence did not match the pinned blob' : 'Proofmesh resolved only some of its imports' } : {}) },
        createdBy: 'proofmesh',
      });
    }

    // rules1/http-contract: an observed HTTP client call whose route a contract match ties to a
    // handler in another mapped component suggests a synchronous dependency in source.
    for (const call of calls) {
      const fromC = componentOfPath(call.from);
      const match = matches.find((x) => x.caller === call.from);
      const toC = match && componentOfPath(match.handlerPath);
      if (!fromC || !toC || fromC.id === toC.id) continue;
      const premises = [call.cl.id, match.cl.id];
      addClaim({
        kind: 'inferred', subject: ent(fromC.id, 'component', fromC.name), predicate: 'interacts', object: ent(toC.id, 'component', toC.name),
        state: 'current', env: 'source-only', validFrom: null, validTo: null, evidence: [], premises,
        limitations: [
          'Inferred from static source: whether production runs this path is unknown',
          `Target identified by route contract match${match.cl.attrs.narrowed_by === 'compose_service' ? ', narrowed by the Compose service named like the URL host' : ''}`,
        ],
        attrs: { style: 'sync-http', endpoint: call.endpoint, rule: `${RULES_VERSION}/http-contract` }, createdBy: `${RULES_VERSION}/http-contract`,
      });
      // rules1/api-consumer: calling an endpoint an API declares makes the caller a consumer of that API.
      const exp = exposesByEndpoint.get(call.endpoint);
      if (exp) addClaim({
        kind: 'inferred', subject: fromC.id, predicate: 'consumes', object: exp.subject, state: 'current', env: 'source-only',
        validFrom: null, validTo: null, evidence: [], premises: [call.cl.id, exp.id],
        limitations: ['Inferred from static source and a declared contract'], attrs: { rule: `${RULES_VERSION}/api-consumer`, endpoint: call.endpoint },
        createdBy: `${RULES_VERSION}/api-consumer`,
      });
    }
  }

  // ---- Wiki exports: page versions and declared statements ----
  for (const dir of input.wikiExports) {
    const w = readWikiExport(dir);
    if (!w.complete) limit(`Wiki export ${w.instance} is partial; absence of a page is not evidence of deletion`);
    if (w.versions.some((v) => v.audience?.length === 0)) limit(`Wiki export ${w.instance} has pages without a governed audience; they are unavailable to shared search`);
    for (const v of w.versions) limitations.push(...addWikiVersion(b, w.instance, v, input.capturedAt));
  }
  deriveTargetRules(b);

  c.entities = [...b.entities.values()];
  for (const arr of [c.items, c.revisions, c.spans, c.claims, c.entities, c.snapshots] as { id: string }[][]) arr.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { corpus: c, versions, limitations: uniqueLimitations(limitations) };
}

/** Each limitation once (same text and scope), in a stable order. */
export function uniqueLimitations(all: Limitation[]): Limitation[] {
  const unique = [...new Map(all.map((l) => [`${l.text}\0${l.about ?? ''}`, l])).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return unique.map(([, l]) => l);
}

/** One wiki page version: item, revision, section and statement spans, declared statements and snapshot; returns its limitations. */
export function addWikiVersion(b: Builder, instance: string, v: WikiVersion, capturedAt: string): Limitation[] {
  const { c } = b;
  const nativeId = v.pageId;
  const item = b.itemFor(instance, nativeId, () => {
    // A format-2 audience rides as a second parent so it persists with the item (read in sourceRef).
    const parents = v.audience ? [v.parent, `${AUDIENCE_PARENT}${JSON.stringify(v.audience)}`] : [v.parent];
    return { id: hid('item', instance, nativeId), instance: instance, nativeId, kind: 'page', parents, lifecycle: 'active', currentRevision: null };
  });
  // Oversize: no revision; an oversize current version leaves the page without a current revision.
  if (!v.bytes) return [{ text: `resolver:${instance}/${nativeId}/${v.version} exceeds 1 MiB and was not read`, about: item.id }];
  const text = canonicalText(v.bytes);
  const md = extractMarkdown(text, b.idsOf);
  const rev: Revision = {
    id: hid('rev', instance, nativeId, v.version), itemId: item.id, nativeRevision: String(v.version), capturedAt: capturedAt,
    authoredAt: v.authoredAt, mediaType: 'text/markdown', bodyDigest: sha256(v.bytes), parserVersion: MD_PARSER,
    classification: 'internal', sourceLocator: `resolver:${instance}/${nativeId}/${v.version}`, coverage: 'supported', title: md.title,
  };
  c.revisions.push(rev);
  if (v.isCurrent) item.currentRevision = rev.id;
  const m = addMarkdownClaims(b, rev, text, md, `${instance}/${nativeId}`);
  if (m.isDecision && !m.formsTarget) return m.skipped;
  c.snapshots.push(pageSnapshot(instance, nativeId, v.version, rev, m.isDecision ? 'target' : 'current'));
  return m.skipped;
}

/**
 * md2 over one Markdown revision (a wiki page version, or a Git ADR file #125): section and statement spans,
 * declared claims and frontmatter claims. A decision forms a target only when accepted and not superseded.
 */
export function addMarkdownClaims(b: Builder, rev: Revision, text: string, md: ReturnType<typeof extractMarkdown>, fallbackRef: string): { skipped: Limitation[]; isDecision: boolean; formsTarget: boolean } {
  const { c, ent, addClaim, resolveName } = b;
  const status = (md.frontmatter.status ?? 'unknown').toLowerCase();
  const isDecision = md.headings.some((h) => /^decision/i.test(h.text));
  const lines = text.split('\n');
  // #84: one span per heading section and one for any text before the first heading (the whole page
  // when it has no headings), so every page is searchable by its body. No claims; comment text is never stored.
  // #90: a section ends at the next heading of any level, so sections never nest and no text is indexed twice;
  // a heading with no text under it (often the H1 page title, which retrieval already indexes) gets no span.
  const first = md.headings[0]?.startLine;
  const sections = md.headings.map((h, i) => ({ ...h, endLine: (md.headings[i + 1]?.startLine ?? lines.length + 1) - 1 }));
  for (const h of [{ text: '', occurrence: 0, startLine: first ? md.body + 1 : 1, endLine: first ? first - 1 : lines.length }, ...sections]) {
    const body = md.visible.slice(h.startLine - 1, h.endLine).join('\n');
    const under = md.visible.slice(h.text ? h.startLine : h.startLine - 1, h.endLine).join('').trim(); // text below the heading line
    if (first && !under) continue;
    b.addSpan({
      id: hid('span', rev.id, 'section', h.startLine), revisionId: rev.id,
      selector: { ...(h.text ? { heading: h.text, occurrence: h.occurrence } : {}), lines: [h.startLine, h.endLine] },
      quoteDigest: sha256(lines.slice(h.startLine - 1, h.endLine).join('\n')), sourceLocator: `${rev.sourceLocator}#L${h.startLine}-L${h.endLine}`, text: body,
    });
  }
  for (const st of md.statements) {
    const h = st.heading!;
    const span: Span = {
      id: hid('span', rev.id, st.line), revisionId: rev.id,
      selector: { heading: h.text, occurrence: h.occurrence, lines: [st.line, st.line] },
      quoteDigest: sha256(lines[st.line - 1]), sourceLocator: `${rev.sourceLocator}#${encodeURIComponent(h.text)}:${h.occurrence}`,
    };
    b.addSpan(span);
    // A configuration rule (#92) names a repository path or glob and a literal key or package, never a mapped entity.
    const config = ['declares-key', 'shares', 'forbids-import', 'forbids-reach', 'entry-point', 'allows-imports', 'allows-importers', 'independent', 'layers', 'acyclic'].includes(st.predicate);
    // A waiver (#127) names a rule ID and a path glob, never a mapped entity.
    const waiver = st.predicate === 'waives';
    const subject = config ? ent(`path:${st.subject}`, 'path', st.subject) : waiver ? ent(`rule:${st.subject}`, 'rule', st.subject) : resolveName(st.subject);
    const object = config || waiver ? st.object : st.predicate === 'owned_by' ? ent(`team:${st.object}`, 'team', st.object) : resolveName(st.object);
    const lim: string[] = [];
    if (object.startsWith('unresolved:') || subject.startsWith('unresolved:')) lim.push('Names an entity with no reviewed mapping');
    if (object.startsWith('ambiguous:') || subject.startsWith('ambiguous:')) lim.push('Names an entity more than one reviewed mapping claims; requires review');
    addClaim({
      kind: 'declared', subject, predicate: st.predicate, object,
      state: isDecision ? 'target' : 'current', env: st.env ?? 'unspecified',
      validFrom: isDecision ? dateStart(md.targetDate) : null, validTo: null, evidence: [span.id], premises: [], limitations: lim,
      attrs: {
        approval: status, ...(st.style ? { style: st.style } : {}), ...st.settings, ...(md.targetDate ? { targetDate: md.targetDate } : {}),
        ...(st.ruleId ? { ruleId: st.ruleId } : {}), ...(st.severity ? { severity: st.severity } : {}),
      },
      createdBy: MD_PARSER,
    });
  }
  const skipped = Object.entries(md.uninterpreted).map(([h, n]) =>
    ({ text: `${rev.sourceLocator}: ${n} ${n === 1 ? 'sentence' : 'sentences'} in "${h}" ${n === 1 ? 'was' : 'were'} not interpreted (${MD_PARSER})`, about: rev.id }));
  if (skipped.length) rev.coverage = 'partial';
  // md2 decision records: frontmatter status and supersession links are declared claims on the record.
  const fm = md.frontmatter;
  const ref = fm.id ?? fallbackRef;
  const fmClaim = (key: string, predicate: string, object: string) => {
    const line = md.frontmatterLines[key];
    if (!line) return; // key the line scan cannot place (e.g. quoted): no anchor, no claim
    const span: Span = {
      id: hid('span', rev.id, line), revisionId: rev.id, selector: { lines: [line, line] },
      quoteDigest: sha256(lines[line - 1]), sourceLocator: `${rev.sourceLocator}#L${line}`,
    };
    b.addSpan(span);
    addClaim({
      kind: 'declared', subject: ent(`decision:${ref}`, 'decision', ref), predicate, object, state: 'current', env: 'unspecified',
      validFrom: null, validTo: null, evidence: [span.id], premises: [], limitations: [], attrs: { approval: status }, createdBy: MD_PARSER,
    });
  };
  const refs = (key: string) => (fm[key] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (isDecision) {
    if (fm.status) fmClaim('status', 'status', status);
    for (const r of refs('supersedes')) fmClaim('supersedes', 'supersedes', ent(`decision:${r}`, 'decision', r));
    for (const r of refs('superseded-by')) fmClaim('superseded-by', 'superseded_by', ent(`decision:${r}`, 'decision', r));
    if (fm['supersedes-version']) fmClaim('supersedes-version', 'supersedes_version', fm['supersedes-version']);
  }
  // Only an accepted decision that does not declare itself superseded forms a target; supersession
  // declared by another accepted record is applied in authorizedView. Conflicting accepted records all stay.
  return { skipped, isDecision, formsTarget: isDecision && status === 'accepted' && !refs('superseded-by').length };
}

export const pageSnapshot = (instance: string, pageId: string, version: number | string, rev: Revision, state: Snapshot['state']): Snapshot => ({
  id: hid('snap', instance, pageId, version), scope: `${instance}/${pageId}`, state, effectiveAt: rev.authoredAt ?? rev.capturedAt, revisionIds: [rev.id], label: `${instance} page ${pageId} v${version}`,
});

/** Rules over target statements; they combine statements of one revision only, so they run per page. */
export function deriveTargetRules(b: Builder) {
  const { c, addClaim } = b;
  // rules1/event-hop: in a target, A publishes E and B consumes E means A interacts with B asynchronously.
  const targetClaims = c.claims.filter((k) => k.state === 'target' && k.kind === 'declared');
  const revOf = (k: Claim) => c.spans.find((s) => s.id === k.evidence[0])?.revisionId;
  for (const pub of targetClaims.filter((k) => k.predicate === 'publishes')) {
    // Only statements of the same revision combine; versions of a decision are never mixed.
    for (const sub of targetClaims.filter((k) => k.predicate === 'consumes' && k.object === pub.object && k.subject !== pub.subject && revOf(k) === revOf(pub))) {
      addClaim({
        kind: 'inferred', subject: pub.subject, predicate: 'interacts', object: sub.subject, state: 'target', env: pub.env,
        validFrom: pub.validFrom, validTo: null, evidence: [], premises: [pub.id, sub.id],
        limitations: [], attrs: { style: 'async-event', via: pub.object, approval: pub.attrs.approval, rule: `${RULES_VERSION}/event-hop` },
        createdBy: `${RULES_VERSION}/event-hop`,
      });
    }
  }
  // Target "calls" statements are interactions too.
  for (const k of targetClaims.filter((x) => x.predicate === 'calls')) {
    addClaim({
      kind: 'inferred', subject: k.subject, predicate: 'interacts', object: k.object, state: 'target', env: k.env, validFrom: k.validFrom,
      validTo: null, evidence: [], premises: [k.id], limitations: [], attrs: { style: k.attrs.style ?? 'unspecified', approval: k.attrs.approval, rule: `${RULES_VERSION}/call` },
      createdBy: `${RULES_VERSION}/call`,
    });
  }
  // Supersession is not applied here: it depends on who can see the superseding record (authorizedView).
}

export const loadJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
/** A build-adapter signature's fields: split at `; ` outside a JSON string, a quoted value decoded (proofmesh FR10092, #963). */
export const signatureFields = (sig: string): Record<string, string> =>
  Object.fromEntries([...sig.matchAll(/(?:^|; )(.*?): ("(?:[^"\\]|\\.)*"|[^;]*?)(?=; |$)/gy)].map(([, k, v]) => [k, v.startsWith('"') ? JSON.parse(v) : v]));

export const fixturePath = (...p: string[]) => join(import.meta.dirname, '..', 'fixtures', ...p);
