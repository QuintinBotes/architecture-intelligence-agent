// Proofmesh is the code and IaC fact extractor (ADR-011). It runs as a subprocess with its own
// data directory; this module reads its documented snapshot export and refuses anything it has
// not been tested against. Proofmesh is never used for query-time search or traversal.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { commandLog, PublicError } from '../util.ts';

// 0.21: the scripts/install-proofmesh.sh build, the only one the suite runs against (--version names it since proofmesh#906).
export const SUPPORTED_STORE_FORMATS = ['0.21'];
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
export interface PmSnapshot {
  commit: string; storeFormat: string; exportSchema: string;
  adapters: { id: string; version: string }[]; files: Record<string, string>;
  symbols: PmSymbol[]; facts: PmFact[];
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

function pm(dataDir: string, args: string[]): string {
  commandLog.push(`proofmesh ${args.slice(0, args[0] === 'repo' || args[0] === 'snapshot' ? 2 : 1).join(' ')}`);
  const timeout = pmTimeoutMs();
  try {
    return execFileSync(process.env.ARCHINTEL_PROOFMESH ?? 'proofmesh', ['--data-dir', dataDir, ...args], {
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

/** Index one pinned commit and return its parsed export. The working tree is not read. */
export function extractCommit(repoPath: string, commit: string, dataDir: string, name: string): PmSnapshot {
  const snap = readSnapshotExport(exportCommit(repoPath, commit, dataDir, name));
  if (snap.commit !== commit) throw new PublicError('EXTRACTOR_MISMATCH', 'Proofmesh exported a different commit than requested');
  return snap;
}

/** Index one pinned commit and return the raw snapshot export bytes. */
export function exportCommit(repoPath: string, commit: string, dataDir: string, name: string): Buffer {
  if (!existsSync(join(dataDir, 'catalog.db'))) {
    mkdirSync(dataDir, { recursive: true });
    pm(dataDir, ['init']);
  }
  const listed = pm(dataDir, ['repo', 'list']);
  if (!listed.split('\n').some((l) => l.split(/\s+/).includes(name))) pm(dataDir, ['repo', 'add', repoPath, '--name', name]);
  pm(dataDir, ['index', name, '--rev', commit]);
  const out = join(dataDir, `export-${commit}.pmsnap`);
  rmSync(out, { force: true });
  pm(dataDir, ['snapshot', 'export', name, '--out', out]);
  const bytes = readFileSync(out);
  rmSync(out, { force: true });
  return bytes;
}

/** Parse `proofmesh-snapshot <v>\n<manifest json>\n<store bytes><replay objects...>` and read the sealed store. */
export function readSnapshotExport(bytes: Buffer): PmSnapshot {
  const nl1 = bytes.indexOf(10), nl2 = bytes.indexOf(10, nl1 + 1);
  const header = bytes.subarray(0, nl1).toString();
  const m = /^proofmesh-snapshot (\S+)$/.exec(header);
  if (!m || !SUPPORTED_EXPORT_SCHEMAS.includes(m[1])) throw new PublicError('EXTRACTOR_FORMAT', `Unsupported Proofmesh export header: ${header.slice(0, 40)}`);
  const manifest = JSON.parse(bytes.subarray(nl1 + 1, nl2).toString());
  const store = bytes.subarray(nl2 + 1, nl2 + 1 + Number(manifest.store?.bytes ?? 0));
  const digest = createHash('sha256').update(store).digest('hex');
  if (digest !== manifest.store?.sha256) throw new PublicError('EXTRACTOR_INTEGRITY', 'Proofmesh store digest does not match its manifest');
  if (manifest.snapshot?.analysis_mode !== 'no_execution') throw new PublicError('EXTRACTOR_TRUST', 'Refusing a Proofmesh snapshot not built in no_execution mode');

  const tmp = join(process.env.TMPDIR ?? '/tmp', `archintel-pm-${process.pid}-${digest.slice(0, 12)}.sqlite`);
  writeFileSync(tmp, store, { mode: 0o600 });
  const db = new DatabaseSync(tmp, { readOnly: true });
  try {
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
      files: manifest.files ?? {}, symbols: [...sym.values()], facts,
    };
  } finally {
    db.close();
    rmSync(tmp, { force: true });
  }
}
