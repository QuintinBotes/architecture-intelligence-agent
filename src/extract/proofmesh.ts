// Proofmesh is the code and IaC fact extractor (ADR-011). It runs as a subprocess with its own
// data directory; this module reads its documented snapshot export and refuses anything it has
// not been tested against. Proofmesh is never used for query-time search or traversal.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { commandLog, PublicError } from '../util.ts';

// 0.23: the scripts/install-proofmesh.sh build, the only one the suite runs against (--version names it since proofmesh#906).
export const SUPPORTED_STORE_FORMATS = ['0.23'];
export const SUPPORTED_EXPORT_SCHEMAS = ['0.2'];

export interface PmSymbol { key: string; kind: string; name: string; qualifiedName: string; signature: string | null; path: string; startLine: number; endLine: number; evidence: PmEvidence }
export interface PmEvidence {
  path: string; startLine: number; endLine: number; startByte: number; endByte: number;
  objectHash: string; extractor: string; extractorVersion: string; sourceKind: string;
}
export interface PmFact {
  type: string; origin: string; resolution: string; reason: string | null;
  detail: Record<string, string>; source: PmSymbol; target: PmSymbol | null; targetFile: string | null;
  candidates: PmSymbol[]; evidence: PmEvidence[]; adapter: string; adapterVersion: string;
}
/**
 * A configuration fact (proofmesh#1061): a package.json key (module `package.json`) or a module-federation shared
 * entry (module `module-federation`) read from a file.
 */
export interface PmConfigFact {
  path: string; module: string; name: string; detail: Record<string, string>; evidence: PmEvidence[];
  adapter: string; adapterVersion: string;
}
/** How a configuration reader read a file (proofmesh#1068): `complete`, or `partial` or `failed` with Proofmesh's reason. */
export interface PmConfigRead { path: string; status: 'complete' | 'partial' | 'failed'; reason: string | null }
/** A file's import of a repository file (#126): `static`, `dynamic`, `re_export` or `type_only`, with its evidence. */
/** `package` (#195): `target` is a declared package's import specifier (`lodash/fp`, `node:fs`), not a repository file. */
export interface PmImport { path: string; target: string; kind: string; evidence: PmEvidence[]; adapter: string; adapterVersion: string; package?: true }
/** How a language adapter read a file's imports: `complete`, or `partial` when some import did not resolve. */
export interface PmImportRead { path: string; status: string }
export interface PmSnapshot {
  commit: string; storeFormat: string; exportSchema: string;
  adapters: { id: string; version: string }[]; files: Record<string, string>;
  symbols: PmSymbol[]; facts: PmFact[]; config: PmConfigFact[]; configReads: PmConfigRead[];
  imports: PmImport[]; importReads: PmImportRead[];
  coverage: PmCoverage[]; // what Proofmesh says it did not read, or read only in part
}
/** reason is our class; detail is Proofmesh's own disposition detail or unresolved name, verbatim. */
export interface PmCoverage { path: string; reason: string; detail: string }

/** Reason class for a file Proofmesh did not index; unknown dispositions pass through by name. */
export const coverageReason = (disposition: string, detail: string): string =>
  detail.startsWith('max_file_bytes:') ? 'oversize'
    : detail.startsWith('vendored:') ? 'vendored'
      : detail.startsWith('templated') ? 'templated'
        : detail.startsWith('nesting_limit') ? 'nesting-limit' // valid YAML the reader declines, not malformed
          : disposition === 'failed' || detail.startsWith('invalid_yaml') ? 'malformed'
            : disposition === 'excluded_by_rule' ? 'excluded'
              : disposition === 'indexed' ? detail.split(':')[0] : disposition;

const pmEnv = (): Record<string, string> => ({
  // No tokens or user credentials reach the extractor.
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: process.env.HOME ?? '/nonexistent',
  TMPDIR: process.env.TMPDIR ?? '/tmp',
});

/** Per-command limit; large repositories need more (ARCHINTEL_PROOFMESH_TIMEOUT_MS). */
const pmTimeoutMs = () => Number(process.env.ARCHINTEL_PROOFMESH_TIMEOUT_MS) || 600_000;
// Progress lines such as "[3s] discover" say nothing about why a command failed.
const PROGRESS = /^\[\d+(\.\d+)?m?s\]/;

function pm(dataDir: string | null, args: string[]): string {
  commandLog.push(`proofmesh ${args.slice(0, args[0] === 'repo' || args[0] === 'snapshot' ? 2 : 1).join(' ')}`);
  const timeout = pmTimeoutMs();
  try {
    return execFileSync(process.env.ARCHINTEL_PROOFMESH ?? 'proofmesh', [...(dataDir ? ['--data-dir', dataDir] : []), ...args], {
      env: pmEnv(), stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout,
    }).toString();
  } catch (e) {
    const err = e as { code?: string; signal?: string; stderr?: Buffer };
    if (err.code === 'ENOENT') throw new PublicError('EXTRACTOR_MISSING', 'Proofmesh is not installed; run scripts/install-proofmesh.sh');
    if (err.code === 'ETIMEDOUT') throw new PublicError('EXTRACTOR_TIMEOUT', `Proofmesh ${args[0]} exceeded ${timeout} ms; raise ARCHINTEL_PROOFMESH_TIMEOUT_MS for large repositories`);
    const lines = String(err.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const reason = lines.filter((l) => !PROGRESS.test(l)).at(-1) ?? lines.at(-1) ?? `exit ${err.signal ?? 'unknown'}`;
    throw new PublicError('EXTRACTOR_FAILED', `Proofmesh ${args[0]} failed: ${reason}`);
  }
}

let build: string | undefined;
/** The Proofmesh build, e.g. `0.1.0+b969a58`: store format and export schema alone do not tell builds apart (#111). */
export const proofmeshBuild = (): string => (build ??= pm(null, ['--version']).trim());

/** Index one pinned commit and return its parsed export. The working tree is not read. */
export function extractCommit(repoPath: string, commit: string, dataDir: string, name: string): PmSnapshot {
  const out = exportCommitFile(repoPath, commit, dataDir, name);
  let snap: PmSnapshot;
  try { snap = readSnapshotExport(out); } finally { rmSync(out, { force: true }); }
  if (snap.commit !== commit) throw new PublicError('EXTRACTOR_MISMATCH', 'Proofmesh exported a different commit than requested');
  return snap;
}

/** Index one pinned commit and return the raw snapshot export bytes. */
export function exportCommit(repoPath: string, commit: string, dataDir: string, name: string): Buffer {
  const out = exportCommitFile(repoPath, commit, dataDir, name);
  try { return readFileSync(out); } finally { rmSync(out, { force: true }); }
}

const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };

/** Index one pinned commit and write its snapshot export to a file; the caller removes it. */
function exportCommitFile(repoPath: string, commit: string, dataDir: string, name: string): string {
  if (!existsSync(join(dataDir, 'catalog.db'))) {
    mkdirSync(dataDir, { recursive: true });
    pm(dataDir, ['init']);
  }
  // A reused data directory (#205) may already name this repository: only at the same path, never another checkout.
  const row = pm(dataDir, ['repo', 'list']).split('\n').map((l) => l.trim().split(/\s+/)).find((c) => c[1] === name);
  if (!row) pm(dataDir, ['repo', 'add', repoPath, '--name', name]);
  else if (real(row.slice(2).join(' ')) !== real(repoPath)) {
    throw new PublicError('EXTRACTOR_MISMATCH', `The Proofmesh data directory registers ${name} at another path; use one data directory per checkout`);
  }
  pm(dataDir, ['index', name, '--rev', commit]);
  const out = join(dataDir, `export-${commit}.pmsnap`);
  rmSync(out, { force: true });
  pm(dataDir, ['snapshot', 'export', name, '--out', out]);
  return out;
}

const CHUNK = 8 << 20;

/**
 * A file's import read (#126, #176): `complete` or `partial` for code; `unsupported` for a file that cannot import
 * code, read by an adapter (a manifest, a workflow, SQL) or, since proofmesh#1297, prose, data or binary no adapter
 * reads (`no_adapter:`). A template, an excluded file or an adapter that did not run (T010) yields nothing, nor does
 * `not_run`: those stay unknown.
 */
export function importReadStatus(imports: string | undefined, detail: string | null | undefined): string | undefined {
  if (imports === 'complete' || imports === 'partial') return imports;
  if (imports === 'unsupported' && (!detail || detail.startsWith('no_adapter:'))) return imports;
  return undefined;
}

/**
 * Parse `proofmesh-snapshot <v>\n<manifest json>\n<store bytes><replay objects...>` and read the sealed store.
 * `src` is the export's bytes or its path; a path is read in chunks, so an export may exceed what one Buffer holds (#66).
 */
export function readSnapshotExport(src: Buffer | string): PmSnapshot {
  const fd = typeof src === 'string' ? openSync(src, 'r') : null;
  const at = (pos: number, len: number): Buffer => {
    if (fd === null) return (src as Buffer).subarray(pos, pos + len);
    const b = Buffer.allocUnsafe(len);
    return b.subarray(0, readSync(fd, b, 0, len, pos));
  };
  const line = (pos: number): Buffer => { // the bytes from pos up to the next newline
    const parts: Buffer[] = [];
    for (let p = pos; ; p += CHUNK) {
      const c = at(p, CHUNK), i = c.indexOf(10);
      if (i >= 0) return Buffer.concat([...parts, c.subarray(0, i)]);
      if (c.length < CHUNK) throw new PublicError('EXTRACTOR_FORMAT', 'Truncated Proofmesh export');
      parts.push(c);
    }
  };
  const tmp = join(process.env.TMPDIR ?? '/tmp', `archintel-pm-${process.pid}-${randomBytes(6).toString('hex')}.sqlite`);
  let db: DatabaseSync | undefined;
  try {
    const head = line(0), header = head.toString();
    const m = /^proofmesh-snapshot (\S+)$/.exec(header);
    if (!m || !SUPPORTED_EXPORT_SCHEMAS.includes(m[1])) throw new PublicError('EXTRACTOR_FORMAT', `Unsupported Proofmesh export header: ${header.slice(0, 40)}`);
    const mf = line(head.length + 1);
    const manifest = JSON.parse(mf.toString());
    // Copy only the store's byte range to the temp file, hashing as it goes; replay objects are never read.
    const base = head.length + mf.length + 2, want = Number(manifest.store?.bytes ?? 0), hash = createHash('sha256');
    const out = openSync(tmp, 'w', 0o600);
    try {
      for (let p = 0, c: Buffer; p < want && (c = at(base + p, Math.min(CHUNK, want - p))).length; p += c.length) { hash.update(c); writeSync(out, c); }
    } finally { closeSync(out); }
    if (hash.digest('hex') !== manifest.store?.sha256) throw new PublicError('EXTRACTOR_INTEGRITY', 'Proofmesh store digest does not match its manifest');
    if (manifest.snapshot?.analysis_mode !== 'no_execution') throw new PublicError('EXTRACTOR_TRUST', 'Refusing a Proofmesh snapshot not built in no_execution mode');
    db = new DatabaseSync(tmp, { readOnly: true });
    const fmt = (db.prepare("SELECT value FROM meta WHERE key = 'format_version'").get() as { value?: string } | undefined)?.value
      ?? manifest.snapshot.format_version;
    if (!SUPPORTED_STORE_FORMATS.includes(fmt)) throw new PublicError('EXTRACTOR_FORMAT', `Unsupported Proofmesh store format ${fmt}`);

    const toEvidence = (e: Record<string, string & number>): PmEvidence => ({
      path: e.path, startLine: e.start_line, endLine: e.end_line, startByte: e.start_byte, endByte: e.end_byte,
      objectHash: e.object_hash, extractor: e.extractor, extractorVersion: e.extractor_version, sourceKind: e.source_kind,
    });
    const symRows = db.prepare(`SELECT s.id, s.stable_key, s.kind, s.name, s.qualified_name, s.signature, f.path, s.start_line, s.end_line,
        e.start_line AS e_start_line, e.end_line AS e_end_line, e.start_byte, e.end_byte, e.object_hash, e.extractor, e.extractor_version, e.source_kind
      FROM symbol s JOIN file f ON f.id = s.file_id JOIN evidence e ON e.id = s.evidence_id
      WHERE e.analysis_mode = 'no_execution'`).all() as Record<string, string & number>[];
    const sym = new Map<string, PmSymbol>(symRows.map((r) => [r.id, {
      key: r.stable_key, kind: r.kind, name: r.name, qualifiedName: r.qualified_name, signature: r.signature ?? null, path: r.path, startLine: r.start_line, endLine: r.end_line,
      evidence: toEvidence({ ...r, start_line: r.e_start_line, end_line: r.e_end_line }),
    }]));
    const evStmt = db.prepare(`SELECT f.path, e.start_line, e.end_line, e.start_byte, e.end_byte, e.object_hash, e.extractor, e.extractor_version, e.source_kind
      FROM assertion_evidence ae JOIN evidence e ON e.id = ae.evidence_id JOIN file f ON f.id = e.file_id
      WHERE ae.assertion_id = ? ORDER BY f.path, e.start_byte`);
    const candStmt = db.prepare('SELECT symbol_id FROM assertion_candidate WHERE assertion_id = ? ORDER BY rank, symbol_id');
    const rows = db.prepare(`SELECT id, type, origin, resolution, reason, detail, source_kind, source_id, target_kind, target_id, adapter, adapter_version, analysis_mode
      FROM assertion WHERE source_kind = 'symbol' AND resolution IN ('resolved','resolved_external','ambiguous','candidate')`).all() as Record<string, string>[];
    const filePath = new Map((db.prepare('SELECT id, path FROM file').all() as Record<string, string>[]).map((r) => [r.id, r.path]));
    const facts: PmFact[] = [];
    for (const r of rows) {
      if (r.analysis_mode !== 'no_execution') continue;
      const source = sym.get(r.source_id);
      if (!source) continue;
      facts.push({
        type: r.type, origin: r.origin, resolution: r.resolution, reason: r.reason,
        detail: r.detail ? JSON.parse(r.detail) : {},
        source, target: r.target_kind === 'symbol' ? sym.get(r.target_id) ?? null : null, targetFile: r.target_kind === 'file' ? filePath.get(r.target_id) ?? null : null,
        candidates: (candStmt.all(r.id) as { symbol_id: string }[]).flatMap((c) => sym.get(c.symbol_id) ?? []),
        evidence: (evStmt.all(r.id) as Record<string, string & number>[]).map(toEvidence),
        adapter: r.adapter, adapterVersion: r.adapter_version,
      });
    }
    // Every file a configuration reader considered says how it read it, apart from the file's other readers (proofmesh#1068).
    const fileRows = db.prepare('SELECT path, disposition_detail, capabilities FROM file ORDER BY path').all() as Record<string, string | null>[];
    const configReads: PmConfigRead[] = fileRows.flatMap((f) => {
      const status = (JSON.parse(f.capabilities ?? '{}') as Record<string, string>).configuration as PmConfigRead['status'] | undefined;
      return status ? [{ path: f.path!, status, reason: status === 'complete' ? null : f.disposition_detail?.replace(/^configuration_partial:/, '') ?? status }] : [];
    });
    const importReads: PmImportRead[] = fileRows.flatMap((f) => {
      const status = importReadStatus((JSON.parse(f.capabilities ?? '{}') as Record<string, string>).imports, f.disposition_detail);
      return status ? [{ path: f.path!, status }] : [];
    });
    const imports: PmImport[] = (db.prepare(`SELECT a.id, f.path, coalesce(t.path, x.module) AS target, x.module IS NOT NULL AS package, a.detail, a.adapter, a.adapter_version
        FROM assertion a JOIN file f ON f.id = a.source_id LEFT JOIN file t ON a.target_kind = 'file' AND t.id = a.target_id
          LEFT JOIN external_symbol x ON a.target_kind = 'external' AND x.id = a.target_id
        WHERE a.type = 'imports' AND a.source_kind = 'file' AND a.analysis_mode = 'no_execution'
          AND ((a.target_kind = 'file' AND a.resolution = 'resolved') OR (a.target_kind = 'external' AND a.resolution = 'resolved_external'))
          AND coalesce(t.path, x.module) IS NOT NULL
        ORDER BY f.path, a.site_byte`).all() as Record<string, string>[]).map((r) => ({
      path: r.path, target: r.target, kind: (r.detail ? JSON.parse(r.detail).kind : undefined) ?? 'static',
      evidence: (evStmt.all(r.id) as Record<string, string & number>[]).map(toEvidence), adapter: r.adapter, adapterVersion: r.adapter_version,
      ...(Number(r.package) ? { package: true as const } : {}),
    }));
    const config: PmConfigFact[] = (db.prepare(`SELECT a.id, f.path, x.module, x.name, a.detail, a.adapter, a.adapter_version
        FROM assertion a JOIN file f ON f.id = a.source_id JOIN external_symbol x ON x.id = a.target_id
        WHERE a.type = 'defines_config' AND a.source_kind = 'file' AND a.resolution = 'resolved_external' AND a.analysis_mode = 'no_execution'
        ORDER BY f.path, a.site_byte, x.name`).all() as Record<string, string>[]).map((r) => ({
      path: r.path, module: r.module, name: r.name, detail: r.detail ? JSON.parse(r.detail) : {},
      evidence: (evStmt.all(r.id) as Record<string, string & number>[]).map(toEvidence), adapter: r.adapter, adapterVersion: r.adapter_version,
    }));
    const coverage: PmCoverage[] = [
      // An indexed file with a detail was read in part (a template, one malformed document of several).
      ...(db.prepare("SELECT path, disposition, disposition_detail FROM file WHERE disposition <> 'indexed' OR disposition_detail IS NOT NULL ORDER BY path").all() as Record<string, string>[])
        .map((r) => ({ path: r.path, reason: coverageReason(r.disposition, r.disposition_detail ?? ''), detail: r.disposition_detail ?? r.disposition })),
      // Constructs Proofmesh saw but did not follow, e.g. a remote module source or an OpenAPI `$ref` to another document; never fetched.
      ...(db.prepare(`SELECT site_path, type, detail FROM assertion WHERE resolution = 'unresolved' AND origin = 'configuration_adapter'
          AND analysis_mode = 'no_execution' ORDER BY site_path, site_byte, type`).all() as Record<string, string>[])
        .map((r) => {
          const d = JSON.parse(r.detail ?? '{}');
          return { path: r.site_path, reason: r.type === 'depends_on' ? 'external-module' : d.rule === 'openapi_external_ref' ? 'external-ref' : 'unresolved-reference', detail: String(d.name ?? d.ref ?? r.type) };
        }),
    ];
    return {
      commit: manifest.commit, storeFormat: fmt, exportSchema: m[1], coverage,
      adapters: (manifest.adapters ?? []).map((a: { id: string; version: string }) => ({ id: a.id, version: a.version })),
      files: manifest.files ?? {}, symbols: [...sym.values()], facts, config, configReads, imports, importReads,
    };
  } finally {
    db?.close();
    rmSync(tmp, { force: true });
    if (fd !== null) closeSync(fd);
  }
}
