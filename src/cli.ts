#!/usr/bin/env node
// archintel: read-only Architecture Intelligence Agent. Errors shown here never name hidden items.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from './authz.ts';
import { ingestFixture, runDemo, writeOutput } from './demo.ts';
import { loadIngest, openLedger, runRecord } from './ledger/port.ts';
import { reviewPacket } from './packet.ts';
import { queryEvidence } from './retrieval/lexical.ts';
import { PublicError, stableStringify } from './util.ts';

const USAGE = `usage: archintel <command>
  demo --principal <name> --out <dir> [--fixture <dir>]
      build the synthetic fixture, ingest it and write a review packet
  ingest-fixture --ledger <dir|postgres-url> [--fixture <dir>]
      worker step only: build and ingest the fixture into a ledger (runs git and Proofmesh)
  review --ledger <dir|postgres-url> --authority <file> --principal <name> --out <dir>
      query step only: authorize, compare and render from a ledger; spawns no process
  query --ledger <dir|postgres-url> --authority <file> --principal <name> --concern <text>
      query step only: up to 12 authorized evidence spans for a concern, as JSON; spawns no process
  migrate --admin-url <postgres-url>
      release step only: create or upgrade the server ledger schema as its owning role
  catalog report [--format json|md]
      print actual describe/detect/recommend gate state per pattern from catalog/gates.json`;

const opt = (rest: string[], names: string[]) =>
  parseArgs({ args: rest, options: Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])) }).values as Record<string, string | undefined>;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'demo') {
    const v = opt(rest, ['principal', 'out', 'fixture']);
    if (!v.principal || !v.out) return usage();
    const run = await ingestFixture(v.fixture);
    try {
      const files = runDemo(v.principal, v.out, run);
      process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n${Object.keys(files).sort().map((n) => `  ${n}\n`).join('')}`);
    } finally { await run.cleanup(); }
    return 0;
  }
  if (cmd === 'ingest-fixture') {
    const v = opt(rest, ['ledger', 'fixture']);
    if (!v.ledger) return usage();
    const ledger = await openLedger(v.ledger);
    const run = await ingestFixture(v.fixture, { ledger });
    try { process.stdout.write(`wrote run ${runRecord(run.ingest).id} to the ledger for tenant ${run.tenant}\n`); } finally { await run.cleanup(); await ledger.close(); }
    return 0;
  }
  if (cmd === 'review') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'out']);
    if (!v.ledger || !v.authority || !v.principal || !v.out) return usage();
    const authority = new FixtureAuthority(JSON.parse(readFileSync(v.authority, 'utf8')) as AuthorityConfig);
    const principal = authority.principal(v.principal);
    const ledger = await openLedger(v.ledger);
    // The tenant comes from the verified principal, never from a request field.
    const ingest = await loadIngest(ledger, principal.tenant).finally(() => ledger.close());
    const { files } = reviewPacket({ ingest, authority, principal });
    writeOutput(v.out, files);
    process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n`);
    return 0;
  }
  if (cmd === 'catalog') {
    const [sub, ...r] = rest;
    const v = opt(r, ['format']);
    if (sub !== 'report' || !['json', 'md', undefined].includes(v.format)) return usage();
    const { catalogReport } = await import('./catalog.ts');
    process.stdout.write(catalogReport(v.format === 'md' ? 'md' : 'json'));
    return 0;
  }
  if (cmd === 'query') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'concern']);
    if (!v.ledger || !v.authority || !v.principal || !v.concern) return usage();
    const authority = new FixtureAuthority(JSON.parse(readFileSync(v.authority, 'utf8')) as AuthorityConfig);
    const principal = authority.principal(v.principal);
    const ledger = await openLedger(v.ledger);
    const ingest = await loadIngest(ledger, principal.tenant).finally(() => ledger.close());
    const view = authorizedView(ingest.corpus, principal, authority, ['retrieve']);
    process.stdout.write(stableStringify(queryEvidence(view, { concern: v.concern }, { asOf: ingest.scenario.asOf })));
    return 0;
  }
  if (cmd === 'migrate') {
    const v = opt(rest, ['admin-url']);
    if (!v['admin-url']) return usage();
    const { migratePg } = await import('./ledger/pg.ts');
    await migratePg(v['admin-url']);
    process.stdout.write('ledger schema is current\n');
    return 0;
  }
  return cmd ? usage() : (process.stdout.write(USAGE + '\n'), 0);
}
const usage = () => (process.stderr.write(USAGE + '\n'), 2);

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof PublicError) {
    process.stderr.write(`archintel: ${e.code}: ${e.message}\n`);
    process.exitCode = 1;
  } else throw e;
}
