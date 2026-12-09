// Synthetic demo: builds the fixture sources, ingests them and writes one review packet.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { FixtureAuthority, type AuthorityConfig } from './authz.ts';
import { adrDir, fixturePath, ingest, loadJson, type Ingest, type Mappings, type Scenario } from './ingest.ts';
import { reviewPacket, type Packet, type PacketRequest } from './packet.ts';
import { LocalLedger } from './ledger/sqlite.ts';
import { loadIngest, runRecord, type Ledger } from './ledger/port.ts';
import { buildFixtureRepo, git, resolveCommit, userExcludes, worktreeCommit } from './sources/git.ts';
import { PublicError } from './util.ts';

export const MARKER = '.archintel-output';

export interface FixtureRun {
  ingest: Ingest; authority: FixtureAuthority; ledger: Ledger; tenant: string;
  produced: Ingest; // what ingestion produced before the ledger round trip (for ledger tests)
  cleanup: () => Promise<void>;
}

/**
 * Build and ingest a fixture directory (default: fixtures/checkout) into a ledger, then read the
 * corpus back from it, so every caller exercises the durable path. Pinned clock; no network.
 */
export async function ingestFixture(fixtureDir = fixturePath('checkout'), opts: { proofmeshDataDir?: string; omitPages?: string[]; ledger?: Ledger } = {}): Promise<FixtureRun> {
  const work = mkdtempSync(join(tmpdir(), 'archintel-'));
  const repo = join(work, 'shop');
  const { B } = buildFixtureRepo(fixtureDir, repo);
  const scenario = loadJson<Scenario>(join(fixtureDir, 'scenario.json'));
  let wiki = join(fixtureDir, 'wiki');
  if (opts.omitPages?.length) {
    // A copy of the export without some pages: used to compare hidden-present with hidden-absent.
    wiki = join(work, 'wiki');
    const m = loadJson<{ pages: { id: string }[] }>(join(fixtureDir, 'wiki', 'manifest.json'));
    m.pages = m.pages.filter((p) => !opts.omitPages!.includes(p.id));
    mkdirSync(wiki, { recursive: true });
    writeFileSync(join(wiki, 'manifest.json'), JSON.stringify(m));
    cpSync(join(fixtureDir, 'wiki', 'pages'), join(wiki, 'pages'), { recursive: true });
  }
  const result = ingest({
    git: [{ instance: scenario.baseline.instance, repo: scenario.baseline.repo, path: repo, commits: [B], adrs: adrDir(scenario) }],
    wikiExports: [wiki],
    mappings: loadJson<Mappings>(join(fixtureDir, 'mappings.json')),
    proofmeshDataDir: opts.proofmeshDataDir ?? join(work, 'proofmesh'),
    capturedAt: scenario.asOf,
  });
  const cfg = loadJson<AuthorityConfig>(join(fixtureDir, 'authority.json'));
  const authority = new FixtureAuthority(cfg);
  const ledger = opts.ledger ?? new LocalLedger(join(work, 'ledger'));
  const produced = { ...result, scenario, baselineCommit: B };
  await ledger.write(cfg.tenant, result.corpus, runRecord(produced));
  return {
    ingest: await loadIngest(ledger, cfg.tenant), authority, ledger, tenant: cfg.tenant, produced,
    cleanup: async () => { if (!opts.ledger) await ledger.close(); rmSync(work, { recursive: true, force: true }); },
  };
}

/** What `check --repo` (ADR-012, #131) runs on: a temporary ledger and a one-principal authority file. */
/** `commit` is what was checked: HEAD, or with `worktree` the working tree made into a commit on `head` (#200). */
export interface LocalRun { ledger: string; authority: string; principal: string; commit: string; head: string; dirty: boolean; cleanup: () => void }
/** `requireRecords` false (#191, `suggest`): a checkout with no accepted record is still read. `worktree` (#200, ADR-012 amended): uncommitted changes too. */
/** `proofmeshData` (#205): a Proofmesh data directory the caller owns and keeps, so a second run on the same checkout indexes only what changed. */
export interface LocalOptions { now?: string; requireRecords?: boolean; worktree?: boolean; proofmeshData?: string }

/**
 * Local single-user mode (ADR-012): ingest one checkout at its HEAD commit into a ledger in a fresh temporary
 * directory, and write an authority with one principal, `local`, granted only that repository. The caller then
 * runs the ordinary authorized path against them; nothing is shared, served or sent anywhere.
 */
export async function ingestLocal(repoDir: string, adrs: string, mappings: Mappings, { now = new Date().toISOString(), requireRecords = true, worktree = false, proofmeshData }: LocalOptions = {}): Promise<LocalRun> {
  const path = resolve(repoDir), repo = basename(path), head = resolveCommit(path, 'HEAD');
  const dirty = git(path, [...userExcludes(), 'status', '--porcelain']).toString().trim() !== ''; // a new file is a change too (#200)
  const commit = worktree ? worktreeCommit(path) : head;
  const work = mkdtempSync(join(tmpdir(), 'archintel-local-'));
  const cleanup = () => rmSync(work, { recursive: true, force: true });
  try {
    const dir = adrs.replace(/^\.\/|\/+$/g, '');
    const scenario: Scenario = {
      asOf: now, concern: `Does ${repo} follow its decision records in ${dir}?`, impactSubject: '',
      baseline: { label: worktree ? `${repo} working tree on HEAD` : `${repo} at HEAD`, instance: 'local', repo, ref: commit, env: 'source-only' },
      target: { label: `Accepted decision records in ${dir}`, instance: 'local', page: `${repo}:${dir}`, version: commit },
    };
    const label = worktree ? `${repo}@${head.slice(0, 12)}+worktree` : undefined; // never passes for a check of a commit
    const result = ingest({ git: [{ instance: 'local', repo, path, commits: [commit], adrs: dir, label }], wikiExports: [], mappings, proofmeshDataDir: proofmeshData ? resolve(proofmeshData) : join(work, 'proofmesh'), capturedAt: now });
    if (requireRecords && !result.corpus.snapshots.some((s) => s.state === 'target')) {
      throw new PublicError('NOT_FOUND', `No accepted decision record with a Decision section under ${dir}/ at ${commit.slice(0, 12)}.`);
    }
    const cfg: AuthorityConfig = {
      tenant: 'local', issuer: 'local', audience: 'local', principals: { local: { subject: 'local', groups: ['local'], purposes: ['retrieve', 'cite', 'export'] } },
      grants: [{ instance: 'local', scope: repo, groups: ['local'] }],
    };
    writeFileSync(join(work, 'authority.json'), JSON.stringify(cfg));
    const note = worktree ? `The working tree was checked as commit ${commit.slice(0, 12)} on HEAD ${head.slice(0, 12)}, made by archintel and on no branch`
      : dirty ? `The working tree has uncommitted changes; only commit ${commit.slice(0, 12)} was checked` : undefined;
    const limitations = note ? [...result.limitations, { text: note }] : result.limitations;
    const ledger = new LocalLedger(join(work, 'ledger'));
    try { await ledger.write(cfg.tenant, result.corpus, runRecord({ ...result, limitations, scenario, baselineCommit: commit })); } finally { await ledger.close(); }
    return { ledger: join(work, 'ledger'), authority: join(work, 'authority.json'), principal: 'local', commit, head, dirty, cleanup };
  } catch (e) { cleanup(); throw e; }
}

/** Which policy epoch and revisions an output was computed from, so purge and revocation can retire it (feature 004). */
export interface Provenance { epoch: number; revisions: string[] }
export const provenance = (p: Packet): Provenance => ({ epoch: p.policyEpoch, revisions: p.view.revisions.map((r) => r.id) });

/** Write files atomically into a directory this tool owns; refuse unrelated directories. */
export function writeOutput(out: string, files: Record<string, string>, prov?: Provenance) {
  const dir = resolve(out);
  if (existsSync(dir) && readdirSync(dir).length && !existsSync(join(dir, MARKER))) {
    throw new PublicError('OUTPUT_REFUSED', `Refusing to write into ${out}: it exists and was not created by archintel`);
  }
  mkdirSync(dirname(dir), { recursive: true });
  const staging = mkdtempSync(join(dirname(dir), '.archintel-staging-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(staging, name), content, { mode: 0o600 });
  writeFileSync(join(staging, MARKER), prov ? JSON.stringify(prov) : 'archintel review packet\n', { mode: 0o600 });
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
}

export async function runDemo(principalName: string, out: string, run: FixtureRun, hooks?: PacketRequest['hooks']): Promise<Record<string, string>> {
  const principal = run.authority.principal(principalName);
  // The demo writes a throwaway local packet (byte-fixed by tests/golden/review), not a managed output: no provenance.
  const { files } = await reviewPacket({ ingest: run.ingest, authority: run.authority, principal, hooks });
  writeOutput(out, files);
  return files;
}
