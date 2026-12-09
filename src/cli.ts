#!/usr/bin/env node
// archintel: read-only Architecture Intelligence Agent. Errors shown here never name hidden items.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { authorityUnavailable, authorizedView, FixtureAuthority, type AuthorityConfig } from './authz.ts';
import { ingestFixture, ingestLocal, provenance, runDemo, writeOutput } from './demo.ts';
import { adrDir, baseVersions, fixturePath, ingest, loadJson, uniqueLimitations, type Ingest, type Mappings, type Scenario } from './ingest.ts';
import { loadIngest, openLedger, runRecord } from './ledger/port.ts';
import type { Principal } from './model.ts';
import { reviewPacket } from './packet.ts';
import { AuditLog, type AuditEvent } from './policy/audit.ts';
import { PolicyBroker } from './policy/broker.ts';
import { authenticateAudited } from './policy/identity.ts';
import { queryEvidence } from './retrieval/lexical.ts';
import { appendRejection } from './service.ts';
import { resolveCommit } from './sources/git.ts';
import { PublicError, stableStringify, usageError } from './util.ts';
import { liveRunContext, reconcileScopes, scopeWorker, type ConnectorConfig } from './worker/scopes.ts';
import { runJob, runWorker, type Phase, type WorkerOptions } from './worker/worker.ts';

const USAGE = `usage: archintel <command>
  demo --principal <name> --out <dir> [--fixture <dir>]
      build the synthetic fixture, ingest it and write a review packet
  ingest-fixture --ledger <dir|postgres-url> [--fixture <dir>]
      worker step only: build and ingest the fixture into a ledger (runs git and Proofmesh)
  worker run --ledger <dir|postgres-url> --scope <git-a|wiki-a|configured> [--fixture <dir>] [--phase backfill|incremental|reconcile] [--tombstones <file>]
      [--connectors <file>] [--tenant <id>] [--mappings <file>] [--scenario <file>]
      worker step only: sync one scope through the connector port; resumes after a crash. A scope named in the
      --connectors file uses its GitHub, Confluence or MediaWiki connector, any other a fixture scope. Tenant, reviewed mappings
      and scenario come from --fixture unless given; a configured scope's run context is built from the scenario's
      GitHub baseline (Proofmesh on the synced blobs) and Confluence target.
      An authoritative delete hides at once and appends a tombstone to the --tombstones log
  purge --ledger <dir|purge-role-url> --tenant <id> [--tombstones <file>] [--staging <dir>]
      purge step only: replay logged tombstones, remove everything derived from deleted items,
      clear managed export staging, expire audit events past retention, then verify by inventory
  restore --ledger <dir|purge-role-url> --tenant <id> --tombstones <file> --backup <id> [--staging <dir>] [--scopes <a,b>] [--fixture <dir>] [--connectors <file>]
      fence a restored copy, replay and purge, reconcile the given scopes through the connectors worker run uses,
      verify, and open only if every reconcile listed its scope completely
  review --ledger <dir|postgres-url> --authority <file> (--token <file> --jwks <file> | --principal <name>) --out <dir> [--tombstones <file>]
      query step only: authenticate, authorize, compare and render from a ledger; spawns no
      process; appends a private-text-free audit trail (ARCHINTEL_AUDIT_KEY keys its handles).
      Serves nothing while the ledger is fenced or lags the --tombstones log
      --principal names a fixture principal without a token (demo and tests only)
  query --ledger <dir|postgres-url> --authority <file> (--token <file> --jwks <file> | --principal <name>) --concern <text> [--tombstones <file>]
      query step only: up to 12 authorized evidence spans for a concern, as JSON; spawns no process;
      authenticates and audits as review does
  workflow <ask|compare|impact|options|history|migrate|views|cite> --ledger <dir|postgres-url> --authority <file>
      (--token <file> --jwks <file> | --principal <name>) [--out <dir>] [--tombstones <file>] plus, per workflow:
      ask --question <text> | impact --entity <id> | history --as-of <iso> | views --scope <entity>
      compare|options|migrate --scope <entity> [--baseline <snap> --target <snap> --mapping-version <v>]
      options [--loss-tolerance zero|bounded] [--latency-budget can-wait-for-dependency|cannot-wait-for-dependency]
              [--team-capacity can-operate-broker|cannot-operate-broker]
      cite --handle <span> --purpose <retrieve|cite|export>
      query step only: template-only review workflows on the authorized view, rechecked before
      output; JSON on stdout, or files under --out for migrate and views; spawns no process
  check --ledger <dir|postgres-url> --authority <file> (--token <file> --jwks <file> | --principal <name>) [--format sarif|facts|rules] [--out <file|dir>] [--tombstones <file>]
  check --repo <dir> [--worktree] [--proofmesh-data <dir>] [--adr-dir docs/adr] [--mappings <file>] [--format sarif|facts|rules] [--out <file|dir>]
  check … --baseline-sarif <previous.sarif> [--fail-on new|all]
      ratchet: each result gets a SARIF baselineState against a previous run of the same source and target;
      with --fail-on new only a new or changed due MUST failure exits 1 (default all)
      --repo checks one checkout at its HEAD commit against its own accepted decision records, as the
      only principal, with a temporary ledger: no token, no network, nothing shared (ADR-012); --worktree checks
      uncommitted changes too, as a commit archintel makes on HEAD without touching the checkout (#200);
      --proofmesh-data keeps Proofmesh's index in a directory you own, so a second run indexes only changes (#205)
      query step only: every rule in the run's target against its baseline on the authorized view, as SARIF 2.1.0
      (each rule's baseline status holds, aspirational or unverifiable) or, with --format facts, one JSON fact per rule
      (pass, fail or unknown), or with --format rules one path-scoped Claude Code rules file per rule into --out <dir>;
      stdout, or --out; exit 1 when a rule whose target is due fails; undecidable is never pass
  suggest --repo <dir> --modules <dir/*> [--worktree] [--proofmesh-data <dir>] [--adr-dir docs/adr] [--out <file>]
      drafts a Proposed decision record of import rules that hold at HEAD, each checked by the code check
      uses, for a person to edit and accept; local mode as check --repo; a draft is never a rule
  serve --ledger <dir|postgres-url> --authority <file> --jwks <file> [--port <n>] [--tombstones <file>]
      local HTTP API on 127.0.0.1: POST /v1/<operation> with a bearer token; query operations only
  mcp --ledger <dir|postgres-url> --authority <file> --jwks <file> (--token-file <file> | env ARCHINTEL_TOKEN) [--tombstones <file>]
      read-only MCP server on stdio for Claude Code; the token is the principal for every call
  migrate --admin-url <postgres-url>
      release step only: create or upgrade the server ledger schema as its owning role
  catalog report [--format json|md]
      print actual describe/detect/recommend gate state per pattern from catalog/gates.json
  eval run --corpus <dir> --split dev|heldout --out <dir>
      grade gold cases; exit 1 if the release is blocked`;

type Args = Record<string, string | undefined>;
interface Request { ingest: Ingest; authority: FixtureAuthority; principal: Principal; audit: AuditLog }

/**
 * One query-step request. Authenticate before opening anything: the tenant comes from the issuer, never the
 * request, and a rejected token is audited only in the tenant-less partition. Then load the tenant's ingest,
 * run `body` and append one allowlisted audit event, pass or fail. `--principal` names a fixture principal
 * without a token (demo and tests only).
 */
async function audited(v: Args, operation: AuditEvent['operation'], body: (r: Request) => Promise<void>): Promise<number> {
  const cfg = JSON.parse(readFileSync(v.authority!, 'utf8')) as AuthorityConfig;
  const authority = new FixtureAuthority(cfg);
  // Without a configured key, handles are still pseudonymous but cannot be linked across runs, and packets name no requester.
  const configured = process.env.ARCHINTEL_AUDIT_KEY;
  const key = configured ?? randomBytes(32).toString('hex');
  const principal = v.token
    ? await authenticateAudited(readFileSync(v.token, 'utf8').trim(), [{ issuer: cfg.issuer, tenant: cfg.tenant, audience: cfg.audience, jwks: JSON.parse(readFileSync(v.jwks!, 'utf8')) }],
      Date.now() / 1000, key, appendRejection(v.ledger!))
    : authority.principal(v.principal!);
  const audit = new AuditLog(key, principal.tenant, randomUUID(), undefined, configured !== undefined);
  const started = performance.now();
  let versions: Record<string, string> | undefined;
  let errorClass: string | undefined;
  const ledger = await openLedger(v.ledger!);
  try {
    const ingest = await loadIngest(ledger, principal.tenant, undefined, v.tombstones);
    versions = ingest.versions;
    await body({ ingest, authority, principal, audit });
    return 0;
  } catch (e) {
    errorClass = e instanceof PublicError ? e.code : 'INTERNAL';
    throw e;
  } finally {
    audit.record({ operation, principal, gate: errorClass ? 'fail' : 'pass', errorClass, ms: Math.round(performance.now() - started), versions });
    await ledger.appendAudit(principal.tenant, audit.events).finally(() => ledger.close());
  }
}

const opt = (rest: string[], names: string[], flags: string[] = []) => Object.fromEntries(Object.entries(parseArgs({ args: rest, options: {
  ...Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])), ...Object.fromEntries(flags.map((n) => [n, { type: 'boolean' as const }])),
} }).values).map(([k, x]) => [k, x === true ? 'true' : x])) as Record<string, string | undefined>;

/** What a local run read (ADR-012, #200): HEAD, HEAD with uncommitted changes left out, or the working tree as a commit. */
const worktreeNote = (cmd: string, l: { commit: string; head: string; dirty: boolean }) => process.stderr.write(l.commit !== l.head
  ? `${cmd}: the working tree is checked as commit ${l.commit.slice(0, 12)} on HEAD ${l.head.slice(0, 12)}, made by archintel and on no branch\n`
  : l.dirty ? `${cmd}: the working tree has uncommitted changes; only commit ${l.commit.slice(0, 12)} is checked (--worktree checks them)\n` : '');

/** A usage error naming the first missing option or, with `identity`, a missing or doubled requester (#108). */
function need<K extends string>(v: Args, required: K[], identity = false): asserts v is Args & Record<K, string> {
  const missing = required.find((n) => !v[n]);
  if (missing) usageError(`missing --${missing}`);
  if (!identity) return;
  if (v.token && v.principal) usageError('--token and --principal are exclusive');
  if (!v.token && !v.principal) usageError('missing --token or --principal');
  if (v.token && !v.jwks) usageError('missing --jwks');
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'demo') {
    const v = opt(rest, ['principal', 'out', 'fixture']);
    need(v, ['principal', 'out']);
    const run = await ingestFixture(v.fixture);
    try {
      const files = await runDemo(v.principal, v.out, run);
      process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n${Object.keys(files).sort().map((n) => `  ${n}\n`).join('')}`);
    } finally { await run.cleanup(); }
    return 0;
  }
  if (cmd === 'ingest-fixture') {
    const v = opt(rest, ['ledger', 'fixture']);
    need(v, ['ledger']);
    const ledger = await openLedger(v.ledger, { create: true });
    const run = await ingestFixture(v.fixture, { ledger });
    try { process.stdout.write(`wrote run ${runRecord(run.ingest).id} to the ledger for tenant ${run.tenant}\n`); } finally { await run.cleanup(); await ledger.close(); }
    return 0;
  }
  if (cmd === 'worker') {
    const v = opt(rest.slice(1), ['ledger', 'scope', 'fixture', 'phase', 'tombstones', 'connectors', 'tenant', 'mappings', 'scenario']);
    if (rest[0] !== 'run') usageError(rest[0] ? `unknown worker command ${rest[0]}` : 'missing worker command');
    need(v, ['ledger', 'scope']);
    if (v.phase && !['backfill', 'incremental', 'reconcile'].includes(v.phase)) usageError('--phase must be backfill, incremental or reconcile');
    const fixture = v.fixture ?? fixturePath('checkout');
    const connectors = v.connectors ? loadJson<ConnectorConfig>(v.connectors) : {};
    const work = mkdtempSync(join(tmpdir(), 'archintel-worker-'));
    const ledger = await openLedger(v.ledger, { create: true });
    // Test-only fault injection: exit at the n-th occurrence of a named checkpoint (`staged#2`).
    const killAt = process.env.ARCHINTEL_KILL_AT;
    const seen = new Map<string, number>();
    try {
      const scenario = loadJson<Scenario>(v.scenario ?? join(fixture, 'scenario.json'));
      const o: WorkerOptions = {
        ...scopeWorker(fixture, ledger, v.scope, work, { tombstoneLog: v.tombstones, connectors, tenant: v.tenant, mappings: v.mappings, scenario: v.scenario }),
        checkpoint: (name) => {
          seen.set(name, (seen.get(name) ?? 0) + 1);
          if (killAt === `${name}#${seen.get(name)}`) process.exit(137);
        },
      };
      const job = v.phase ? await runJob(o, v.phase as Phase) : await runWorker(o);
      if (connectors[v.scope]) {
        if (job.state === 'done') await liveRunContext(o, connectors, v.connectors!, scenario, work, job.limitations);
      } else {
        // The run context review needs (#25). The fixture's last commit is B.
        const { instance, repo } = scenario.baseline;
        const baselineCommit = resolveCommit(join(work, repo), 'HEAD');
        if (v.scope === instance && job.state === 'done') {
          // The baseline snapshot and Proofmesh code facts at the pinned commit, exactly as ingest-fixture builds them (#51).
          // Rows the worker already holds are skipped; this run context is the latest whichever scope syncs next.
          const r = ingest({ git: [{ instance, repo, path: join(work, repo), commits: [baselineCommit], adrs: adrDir(scenario) }], wikiExports: [], mappings: o.mappings, proofmeshDataDir: join(work, 'proofmesh'), capturedAt: o.capturedAt });
          const carried = ((await ledger.run(o.tenant))?.limitations ?? []).filter((l) => l.about); // other scopes' page limitations
          await ledger.write(o.tenant, r.corpus, runRecord({ ...r, limitations: uniqueLimitations([...carried, ...r.limitations]), scenario, baselineCommit }));
        } else if (!(await ledger.run(o.tenant))) {
          const corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };
          await ledger.write(o.tenant, corpus, runRecord({
            corpus, scenario, baselineCommit, versions: baseVersions(o.mappings),
            limitations: [{ text: 'Synced by the ingestion worker: no Proofmesh code facts were extracted' }, ...job.limitations ?? []],
          }));
        }
      }
      const cov = (await ledger.state(o.tenant, 'coverage')).find((c) => c.scope === v.scope);
      process.stdout.write(`scope ${v.scope}: ${job.phase} ${job.state}, coverage ${cov?.state ?? 'unknown'}${cov?.reason ? ` (${cov.reason})` : ''}\n`);
    } finally { await ledger.close(); rmSync(work, { recursive: true, force: true }); }
    return 0;
  }
  if (cmd === 'purge' || cmd === 'restore') {
    const v = opt(rest, ['ledger', 'tenant', 'tombstones', 'staging', 'backup', 'scopes', 'fixture', 'connectors']);
    need(v, cmd === 'restore' ? ['ledger', 'tenant', 'tombstones', 'backup'] : ['ledger', 'tenant']);
    const { purge } = await import('./purge/purge.ts');
    const { restore } = await import('./purge/restore.ts');
    const connectors = v.connectors ? loadJson<ConnectorConfig>(v.connectors) : {};
    const ledger = await openLedger(v.ledger, { create: cmd === 'restore' });
    const work = mkdtempSync(join(tmpdir(), 'archintel-restore-'));
    const now = new Date().toISOString();
    try {
      const out = cmd === 'purge'
        ? await purge(ledger, v.tenant, { now, log: v.tombstones, staging: v.staging })
        : await restore(ledger, v.tenant, {
          backupId: v.backup!, log: v.tombstones!, now, staging: v.staging,
          revalidate: () => reconcileScopes(v.scopes?.split(',') ?? [], (s) => ({
            ...scopeWorker(v.fixture ?? fixturePath('checkout'), ledger, s, work, { connectors }), tenant: v.tenant!,
          })),
        });
      process.stdout.write(stableStringify(out));
      return 'failures' in out && out.failures.length ? 1 : 0;
    } finally { await ledger.close(); rmSync(work, { recursive: true, force: true }); }
  }
  if (cmd === 'review') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'token', 'jwks', 'out', 'tombstones']);
    need(v, ['ledger', 'authority', 'out'], true);
    return audited(v, 'review', async (r) => {
      const { packet, files } = await reviewPacket(r);
      writeOutput(v.out!, files, provenance(packet));
      process.stdout.write(`wrote ${Object.keys(files).length} files to ${v.out}\n`);
    });
  }
  if (cmd === 'workflow') {
    const [sub, ...r] = rest;
    const { runWorkflow, WORKFLOW_ARGS } = await import('./workflows/index.ts');
    const v = opt(r, ['ledger', 'authority', 'principal', 'token', 'jwks', 'out', 'tombstones', ...WORKFLOW_ARGS]);
    need(v, ['ledger', 'authority'], true);
    return audited(v, 'workflow', async (r) => {
      const result = await runWorkflow(sub, v, r) as { files?: Record<string, string> };
      if (v.out && result.files) {
        writeOutput(v.out, result.files);
        process.stdout.write(`wrote ${Object.keys(result.files).length} files to ${v.out}\n`);
      } else process.stdout.write(stableStringify(result));
    });
  }
  if (cmd === 'check') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'token', 'jwks', 'out', 'tombstones', 'format', 'repo', 'adr-dir', 'mappings', 'baseline-sarif', 'fail-on', 'proofmesh-data'], ['worktree']);
    if (!['new', 'all', undefined].includes(v['fail-on'])) usageError('--fail-on must be new or all');
    if (v['fail-on'] === 'new' && !v['baseline-sarif']) usageError('--fail-on new needs --baseline-sarif');
    let local: Awaited<ReturnType<typeof ingestLocal>> | undefined;
    if (v.repo) {
      // Local single-user mode (ADR-012): never against a shared ledger or another requester's identity.
      const shared = ['ledger', 'authority', 'principal', 'token', 'jwks', 'tombstones'].find((n) => v[n]);
      if (shared) usageError(`--repo checks one checkout on its own; --${shared} is for a shared ledger`);
      const mappings: Mappings = v.mappings ? loadJson<Mappings>(v.mappings) : { approvedBy: 'local', approvedAt: 'none', components: [], apis: [], events: [] };
      local = await ingestLocal(v.repo, v['adr-dir'] ?? 'docs/adr', mappings, { worktree: !!v.worktree, proofmeshData: v['proofmesh-data'] });
      Object.assign(v, { ledger: local.ledger, authority: local.authority, principal: local.principal });
      worktreeNote('check', local);
    } else if (v['adr-dir'] || v.mappings || v.worktree || v['proofmesh-data']) usageError('--adr-dir, --mappings, --worktree and --proofmesh-data need --repo');
    need(v, ['ledger', 'authority'], true);
    if (!['sarif', 'facts', 'rules', undefined].includes(v.format)) usageError('--format must be sarif, facts or rules');
    if (v.format === 'rules' && !v.out) usageError('missing --out');
    const { check, facts, ratchet, renderRules } = await import('./workflows/check.ts');
    const previous = v['baseline-sarif'] ? JSON.parse(readFileSync(v['baseline-sarif'], 'utf8')) : undefined;
    let errors = 0;
    await audited(v, 'compareSnapshots', async (r) => {
      const res = await check(r);
      errors = res.errors;
      if (previous) {
        const rt = ratchet(res.sarif, previous);
        res.sarif = rt.sarif;
        if (v['fail-on'] === 'new') errors = rt.newErrors;
        process.stderr.write(`check: against the baseline run, ${rt.counts.new} new, ${rt.counts.updated} changed, ${rt.counts.unchanged} unchanged, ${rt.counts.absent} no longer reported; ${rt.newErrors} new failing\n`);
      }
      if (v.format === 'rules') writeOutput(v.out!, renderRules(res));
      else {
        const body = stableStringify(v.format === 'facts' ? facts(res) : res.sarif);
        if (v.out) writeFileSync(v.out, body); else process.stdout.write(body);
      }
      process.stderr.write(`check: ${res.errors} failing, ${res.warnings} not yet due or not MUST, ${res.review} to review, ${res.passed} passing, ${res.waived} waived\n`);
    }).finally(() => local?.cleanup());
    return errors ? 1 : 0;
  }
  if (cmd === 'suggest') {
    const v = opt(rest, ['repo', 'modules', 'adr-dir', 'out', 'proofmesh-data'], ['worktree']);
    need(v, ['repo', 'modules']);
    if (!/^[\w.@-]+(?:\/[\w.@-]+)*\/\*$/.test(v.modules!)) usageError('--modules must be a directory followed by /*, such as src/*');
    const empty: Mappings = { approvedBy: 'local', approvedAt: 'none', components: [], apis: [], events: [] };
    const local = await ingestLocal(v.repo!, v['adr-dir'] ?? 'docs/adr', empty, { requireRecords: false, worktree: !!v.worktree, proofmeshData: v['proofmesh-data'] });
    worktreeNote('suggest', local);
    Object.assign(v, { ledger: local.ledger, authority: local.authority, principal: local.principal });
    const { suggest } = await import('./workflows/suggest.ts');
    return audited(v, 'workflow', async (r) => {
      const res = await suggest(r, v.modules!);
      if (v.out) writeFileSync(v.out, res.record); else process.stdout.write(res.record);
      process.stderr.write(`suggest: ${res.suggested.length} rules hold, ${res.notSuggested.length} not suggested\n`);
    }).finally(() => local.cleanup());
  }
  if (cmd === 'catalog') {
    const [sub, ...r] = rest;
    const v = opt(r, ['format']);
    if (sub !== 'report') usageError(sub ? `unknown catalog command ${sub}` : 'missing catalog command');
    if (!['json', 'md', undefined].includes(v.format)) usageError('--format must be json or md');
    const { catalogReport } = await import('./catalog.ts');
    process.stdout.write(catalogReport(v.format === 'md' ? 'md' : 'json'));
    return 0;
  }
  if (cmd === 'query') {
    const v = opt(rest, ['ledger', 'authority', 'principal', 'token', 'jwks', 'concern', 'tombstones']);
    need(v, ['ledger', 'authority', 'concern'], true);
    return audited(v, 'queryEvidence', async ({ ingest, authority, principal, audit }) => {
      const stats = { decisions: 0, unknown: 0 };
      const view = await authorizedView(ingest.corpus, principal, new PolicyBroker(authority, audit), ['retrieve'], stats);
      process.stdout.write(stableStringify(queryEvidence(view, { concern: v.concern! }, { asOf: ingest.scenario.asOf, authorityUnavailable: authorityUnavailable(stats) })));
    });
  }
  if (cmd === 'migrate') {
    const v = opt(rest, ['admin-url']);
    need(v, ['admin-url']);
    const { migratePg } = await import('./ledger/pg.ts');
    await migratePg(v['admin-url']);
    process.stdout.write('ledger schema is current\n');
    return 0;
  }
  if (cmd === 'serve') {
    const v = opt(rest, ['ledger', 'authority', 'jwks', 'port', 'tombstones']);
    const port = Number(v.port ?? 7410);
    need(v, ['ledger', 'authority', 'jwks']);
    if (!Number.isInteger(port) || port < 0 || port > 65535) usageError('--port must be an integer from 0 to 65535');
    const { openService } = await import('./service.ts');
    const { runHttp } = await import('./interfaces/http.ts');
    const svc = await openService({ ledger: v.ledger, authority: v.authority, jwks: v.jwks, tombstones: v.tombstones });
    try { await runHttp(svc.service, port, (line) => process.stdout.write(line + '\n')); } finally { await svc.close(); }
    return 0;
  }
  if (cmd === 'mcp') {
    const v = opt(rest, ['ledger', 'authority', 'jwks', 'token-file', 'tombstones']);
    const token = (v['token-file'] ? readFileSync(v['token-file'], 'utf8') : process.env.ARCHINTEL_TOKEN)?.trim();
    need(v, ['ledger', 'authority', 'jwks']);
    if (!token) usageError('missing --token-file or ARCHINTEL_TOKEN');
    const { openService } = await import('./service.ts');
    const { mcpServer } = await import('./interfaces/mcp.ts');
    const svc = await openService({ ledger: v.ledger, authority: v.authority, jwks: v.jwks, tombstones: v.tombstones }, token);
    try { await mcpServer(svc.service, token, process.stdin, process.stdout); } finally { await svc.close(); }
    return 0;
  }
  if (cmd === 'eval') return (await import('./eval/harness.ts')).evalCli(rest);
  return cmd ? usage(`unknown command ${cmd}`) : (process.stdout.write(USAGE + '\n'), 0);
}
const usage = (reason: string) => (process.stderr.write(`archintel: ${reason}\n${USAGE}\n`), 2);

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof PublicError && e.code === 'USAGE') process.exitCode = usage(e.message);
  else if (e instanceof PublicError) {
    process.stderr.write(`archintel: ${e.code}: ${e.message}\n`);
    process.exitCode = 1;
  } else if (String((e as { code?: unknown }).code).startsWith('ERR_PARSE_ARGS_')) process.exitCode = usage((e as Error).message);
  else throw e;
}
