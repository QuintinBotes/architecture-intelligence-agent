#!/usr/bin/env node
// Licence allowlist gate (feature 016): every package under node_modules must declare an SPDX
// licence from ALLOWED. Usage: node scripts/check-licences.ts [node_modules]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ALLOWED = ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense'];

/** SPDX subset: OR needs one allowed term, AND needs all. Mixed AND/OR is rejected for a human to review. */
export function allowed(expr: string | undefined): boolean {
  if (!expr) return false;
  const e = expr.replace(/[()]/g, '').trim();
  if (e.includes(' OR ') && e.includes(' AND ')) return false;
  const terms = e.split(/ OR | AND /).map((t) => t.trim());
  return e.includes(' OR ') ? terms.some((t) => ALLOWED.includes(t)) : terms.every((t) => ALLOWED.includes(t));
}

export function checkLicences(root: string): { checked: number; rejected: string[] } {
  const rejected: string[] = [];
  let checked = 0;
  const visit = (dir: string) => {
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (name.startsWith('.')) continue;
      if (name.startsWith('@')) { visit(join(dir, name)); continue; }
      const pkg = join(dir, name, 'package.json');
      if (!existsSync(pkg)) continue;
      const p = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string; version?: string; license?: string | { type?: string }; licenses?: { type?: string }[] };
      const lic = typeof p.license === 'string' ? p.license : p.license?.type ?? p.licenses?.map((l) => l.type).join(' OR ');
      checked++;
      if (!allowed(lic)) rejected.push(`${p.name}@${p.version}: ${lic ?? 'no licence'}`);
      visit(join(dir, name, 'node_modules'));
    }
  };
  visit(root);
  return { checked, rejected };
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) {
  const { checked, rejected } = checkLicences(process.argv[2] ?? 'node_modules');
  for (const r of rejected) console.error(`licence not allowlisted: ${r}`);
  console.log(`${checked} packages checked, ${rejected.length} rejected`);
  if (rejected.length || !checked) process.exitCode = 1;
}
