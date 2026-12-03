// Markdown wiki export adapter (M1): a manifest of pages, parents and versions. A plain export
// carries no live permissions; the source authority supplies them (docs/ingestion-spec.md).
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { PublicError } from '../util.ts';

export interface WikiVersion { pageId: string; parent: string; version: number; authoredAt: string; bytes: Buffer; isCurrent: boolean }
export interface WikiExport { instance: string; complete: boolean; versions: WikiVersion[] }

export function readWikiExport(dir: string): WikiExport {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'archintel-wiki-export/1') throw new PublicError('SOURCE_FORMAT', 'Unsupported wiki export format');
  const versions: WikiVersion[] = [];
  for (const page of manifest.pages) {
    const latest = Math.max(...page.versions.map((v: { version: number }) => v.version));
    for (const v of page.versions) {
      const rel = normalize(v.file);
      if (rel.startsWith('..') || rel.startsWith('/')) throw new PublicError('SOURCE_FORMAT', 'Export file path escapes the export');
      versions.push({
        pageId: String(page.id), parent: String(page.parent), version: v.version,
        authoredAt: v.authoredAt, bytes: readFileSync(join(dir, rel)), isCurrent: v.version === latest,
      });
    }
  }
  return { instance: manifest.instance, complete: manifest.complete === true, versions };
}
