#!/usr/bin/env node
// Load test (feature 016, SC-002): ten concurrent clients run 100 mixed review/query tasks through
// the real CLI query steps (one process per task) against one fixture ledger, and write latency,
// error, cost and storage figures to build/load-report.json.
//   node scripts/load.ts [--ledger <dir|postgres-url>] [--clients 10] [--tasks 100] [--report <file>]
// A local ledger is built in a temp directory; a Postgres URL must already be migrated (`archintel migrate`).
// Results come from whatever machine runs this (a laptop in the recorded report), not production.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ingestFixture } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { openLedger } from '../src/ledger/port.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const PRINCIPALS = ['reviewer', 'sre', 'guest']; // guest has no export right: its reviews fail closed by design
const CONCERNS = ['settlement interaction', 'checkout deployment', 'payment retries', 'ownership of routes'];

export const percentile = (sorted: number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN;

const bytesIn = (dir: string): number => readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).reduce((n, e) => n + statSync(join(e.parentPath, e.name)).size, 0);

interface Result { op: 'review' | 'query'; principal: string; ms: number; ok: boolean; errorClass: string | null }

function task(i: number, ledger: string, work: string): Promise<Result> {
  const op = i % 2 ? 'query' : 'review';
  const principal = PRINCIPALS[i % PRINCIPALS.length];
  const args = op === 'review'
    ? ['review', '--ledger', ledger, '--authority', fixturePath('checkout', 'authority.json'), '--principal', principal, '--out', join(work, `out-${i}`)]
    : ['query', '--ledger', ledger, '--authority', fixturePath('checkout', 'authority.json'), '--principal', principal, '--concern', CONCERNS[i % CONCERNS.length]];
  const started = performance.now();
  return new Promise((done) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      const errorClass = code === 0 ? null : (/^archintel: ([A-Z_]+):/m.exec(err)?.[1] ?? 'INTERNAL');
      done({ op, principal, ms: performance.now() - started, ok: code === 0, errorClass });
    });
  });
}

const summary = (rs: Result[]) => {
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
  const round = (n: number) => Math.round(n);
  return { n: rs.length, p50Ms: round(percentile(ms, 50)), p95Ms: round(percentile(ms, 95)), maxMs: round(ms.at(-1) ?? NaN),
    errors: rs.filter((r) => !r.ok).length, errorClasses: Object.fromEntries([...new Set(rs.flatMap((r) => r.errorClass ? [r.errorClass] : []))].sort().map((c) => [c, rs.filter((r) => r.errorClass === c).length])) };
};

async function main() {
  const { values: v } = parseArgs({ options: { ledger: { type: 'string' }, clients: { type: 'string', default: '10' }, tasks: { type: 'string', default: '100' }, report: { type: 'string', default: 'build/load-report.json' } } });
  const clients = Number(v.clients), total = Number(v.tasks);
  const work = mkdtempSync(join(tmpdir(), 'archintel-load-'));
  const ledgerLoc = v.ledger ?? join(work, 'ledger');
  const ledger = await openLedger(ledgerLoc, { create: true });
  const run = await ingestFixture(undefined, { ledger });
  const corpus = run.ingest.corpus;
  await run.cleanup();
  await ledger.close();

  const results: Result[] = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(Array.from({ length: clients }, async () => { while (next < total) results.push(await task(next++, ledgerLoc, work)); }));
  const wallMs = performance.now() - started;

  // guest reviews are expected POLICY_BLOCK denials, not failures of the service.
  const unexpected = results.filter((r) => !r.ok && !(r.principal === 'guest' && r.op === 'review' && r.errorClass === 'POLICY_BLOCK'));
  const sourceBytes = bytesIn(fixturePath('checkout', 'repo')) + bytesIn(fixturePath('checkout', 'wiki'));
  const ledgerBytes = v.ledger ? null : bytesIn(ledgerLoc);
  const report = {
    measuredAt: new Date().toISOString(),
    environment: `developer laptop (${cpus().length} CPUs, ${Math.round(totalmem() / 2 ** 30)} GiB, shared with other work), Node ${process.version}: not a production measurement`,
    ledger: v.ledger ? 'postgres' : 'local (node:sqlite)',
    shape: { clients, tasks: total, mix: 'alternating review and query; principals reviewer, sre, guest in rotation', perTask: 'one CLI process: start, open ledger, authorize, compute, write' },
    corpus: { items: corpus.items.length, revisions: corpus.revisions.length, spans: corpus.spans.length, claims: corpus.claims.length },
    wallMs: Math.round(wallMs), throughputPerSec: Math.round((total / wallMs) * 1000 * 10) / 10,
    overall: summary(results), review: summary(results.filter((r) => r.op === 'review')), query: summary(results.filter((r) => r.op === 'query')),
    unexpectedErrors: unexpected.length,
    cost: { modelUsd: 0, note: 'No model egress (ADR-007): cost is compute and storage only.' },
    storage: { sourceBytes, ledgerBytes, amplification: ledgerBytes ? Math.round((ledgerBytes / sourceBytes) * 100) / 100 : null },
    notTested: 'The 50,000-revision envelope: the synthetic fixture is small, so these figures say nothing about scale.',
  };
  rmSync(work, { recursive: true, force: true });
  mkdirSync(dirname(resolve(v.report!)), { recursive: true });
  writeFileSync(v.report!, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (unexpected.length) process.exitCode = 1;
}

if (import.meta.filename === resolve(process.argv[1] ?? '')) await main();
