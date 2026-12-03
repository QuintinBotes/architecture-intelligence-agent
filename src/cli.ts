#!/usr/bin/env node
// archintel: read-only Architecture Intelligence Agent. Errors shown here never name hidden items.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { FixtureAuthority, type AuthorityConfig } from './authz.ts';
import { ingestFixture, runDemo, writeOutput } from './demo.ts';
import type { Ingest } from './ingest.ts';
import { reviewPacket } from './packet.ts';
import { PublicError, stableStringify } from './util.ts';

const USAGE = `usage: archintel <command>
  demo --principal <name> --out <dir> [--fixture <dir>]
      build the synthetic fixture, ingest it and write a review packet
  ingest-fixture --ledger <file> [--fixture <dir>]
      worker step only: build and ingest the fixture into a ledger file (runs git and Proofmesh)
  review --ledger <file> --authority <file> --principal <name> --out <dir>
      query step only: authorize, compare and render from a ledger; spawns no process`;

const opt = (rest: string[], names: string[]) =>
  parseArgs({ args: rest, options: Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])) }).values as Record<string, string | undefined>;

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (cmd === 'demo') {
    const v = opt(rest, ['principal', 'out', 'fixture']);
    if (!v.principal || !v.out) return usage();
    const run = ingestFixture(v.fixture);
    try {
      const files = runDemo(v.principal, v.out, run);
      process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n${Object.keys(files).sort().map((n) => `  ${n}\n`).join('')}`);
    } finally { run.cleanup(); }
    return 0;
  }
  if (cmd === 'ingest-fixture') {
    const v = opt(rest, ['ledger', 'fixture']);
    if (!v.ledger) return usage();
    const run = ingestFixture(v.fixture);
    try { writeFileSync(v.ledger, stableStringify(run.ingest), { mode: 0o600 }); } finally { run.cleanup(); }
    process.stdout.write(`wrote ledger ${v.ledger}\n`);
    return 0;
  }
  if (cmd === 'review') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'out']);
    if (!v.ledger || !v.authority || !v.principal || !v.out) return usage();
    const ingest = JSON.parse(readFileSync(v.ledger, 'utf8')) as Ingest;
    const authority = new FixtureAuthority(JSON.parse(readFileSync(v.authority, 'utf8')) as AuthorityConfig);
    const { files } = reviewPacket({ ingest, authority, principal: authority.principal(v.principal) });
    writeOutput(v.out, files);
    process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n`);
    return 0;
  }
  return cmd ? usage() : (process.stdout.write(USAGE + '\n'), 0);
}
const usage = () => (process.stderr.write(USAGE + '\n'), 2);

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof PublicError) {
    process.stderr.write(`archintel: ${e.code}: ${e.message}\n`);
    process.exitCode = 1;
  } else throw e;
}
