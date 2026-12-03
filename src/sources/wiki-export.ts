// Markdown wiki export adapter: a manifest of pages, parents and versions. A plain export carries
// no live permissions (docs/ingestion-spec.md). Format 1 is the synthetic-fixture form, where the
// fixture authority's grants simulate the source ACL. Format 2 adds a governed audience per export
// or per space; a page with none is ingested but unavailable to everyone (feature 010).
// Errors are PublicErrors that never name a page, space or file.
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { canonicalText, PublicError } from '../util.ts';

const FORMATS = ['archintel-wiki-export/1', 'archintel-wiki-export/2'];
const MAX_PAGE_BYTES = 1024 * 1024; // pilot text bound (constitution VIII)
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

/** `bytes` is null when the file exceeds MAX_PAGE_BYTES: flagged and not read, never truncated. */
export interface WikiVersion {
  pageId: string; parent: string; version: number; authoredAt: string; bytes: Buffer | null; isCurrent: boolean;
  /** Format 2 only: the approved groups, sorted; [] means ungoverned (deny for every purpose). */
  audience?: string[];
}
export interface WikiExport { instance: string; complete: boolean; versions: WikiVersion[] }

const fail = (code: string, message: string): never => { throw new PublicError(code, message); };

/** Read a regular file inside the export, refusing escapes and symbolic links anywhere below the root. */
function readInside(root: string, realRoot: string, file: unknown, cap: number): Buffer | null {
  if (typeof file !== 'string' || !file) return fail('SOURCE_FORMAT', 'Export manifest names a file incorrectly.');
  const full = resolve(root, file);
  const rel = relative(root, full);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) fail('SOURCE_PATH', 'An export file path escapes the export directory.');
  let fd: number;
  try {
    // Any symlink on the path makes the resolved path differ from the lexical one.
    if (realpathSync(full) !== join(realRoot, rel)) fail('SOURCE_PATH', 'An export file path passes through a symbolic link.');
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    if (e instanceof PublicError) throw e;
    return fail('SOURCE_PATH', 'An export file is missing or unreadable.');
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail('SOURCE_PATH', 'An export path is not a regular file.');
    return st.size > cap ? null : readFileSync(fd);
  } finally { closeSync(fd); }
}

/** A governed audience: an administrator-approved, homogeneous set of groups. */
function audienceOf(a: unknown): string[] | undefined {
  if (a === undefined) return undefined;
  const x = a as { groups?: unknown; approvedBy?: unknown; approvedAt?: unknown };
  const ok = Array.isArray(x?.groups) && x.groups.length > 0 && x.groups.every((g) => typeof g === 'string' && g)
    && typeof x.approvedBy === 'string' && x.approvedBy && typeof x.approvedAt === 'string' && !Number.isNaN(Date.parse(x.approvedAt));
  if (!ok) fail('SOURCE_FORMAT', 'Export audience must name groups, approvedBy and approvedAt.');
  return [...new Set(x.groups as string[])].sort();
}

export function readWikiExport(dir: string): WikiExport {
  const root = resolve(dir);
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return fail('SOURCE_PATH', 'The export directory is missing or unreadable.'); }
  const raw = readInside(root, realRoot, 'manifest.json', MAX_MANIFEST_BYTES) ?? fail('SOURCE_FORMAT', 'Export manifest is too large.');
  let manifest: Record<string, any>;
  try { manifest = JSON.parse(canonicalText(raw)); } catch { return fail('SOURCE_FORMAT', 'Export manifest is not valid JSON.'); }
  if (!FORMATS.includes(manifest?.format)) fail('SOURCE_FORMAT', 'Unsupported wiki export format');
  const v2 = manifest.format === FORMATS[1];
  // Format 1 would ignore an audience and fall back to grants alone, which is wider than declared.
  if (!v2 && ('audience' in manifest || 'spaces' in manifest)) fail('SOURCE_FORMAT', 'An audience requires format archintel-wiki-export/2.');
  if (typeof manifest.instance !== 'string' || !manifest.instance || !Array.isArray(manifest.pages)) fail('SOURCE_FORMAT', 'Export manifest is incomplete.');
  const exportAudience = audienceOf(manifest.audience);
  const spaceAudience = new Map(Object.entries(manifest.spaces ?? {}).map(([k, s]) => [k, audienceOf((s as { audience?: unknown })?.audience)]));

  const versions: WikiVersion[] = [];
  const pageIds = new Set<string>();
  for (const page of manifest.pages) {
    if (!['string', 'number'].includes(typeof page?.id) || !Array.isArray(page.versions) || !page.versions.length ||!page.versions.every((v: { version: unknown }) => Number.isInteger(v?.version))) {
      fail('SOURCE_FORMAT', 'Export manifest has a page without valid versions.');
    }
    const pageId = String(page.id);
    if (pageIds.has(pageId)) fail('SOURCE_DUPLICATE', 'Export manifest lists a page more than once.');
    pageIds.add(pageId);
    const nums = page.versions.map((v: { version: number }) => v.version);
    if (new Set(nums).size !== nums.length) fail('SOURCE_DUPLICATE', 'Export manifest lists a page version more than once.');
    const latest = Math.max(...nums);
    const audience = v2 ? (spaceAudience.get(page.space) ?? exportAudience ?? []) : undefined;
    for (const v of page.versions) {
      const bytes = readInside(root, realRoot, v.file, MAX_PAGE_BYTES);
      if (bytes) try { canonicalText(bytes); } catch { fail('SOURCE_ENCODING', 'An export page body is not UTF-8 text.'); }
      versions.push({
        pageId, parent: String(page.parent), version: v.version, authoredAt: v.authoredAt, bytes, isCurrent: v.version === latest,
        ...(audience && { audience }),
      });
    }
  }
  return { instance: manifest.instance, complete: manifest.complete === true, versions };
}
