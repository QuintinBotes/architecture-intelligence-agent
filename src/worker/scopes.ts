// One connector factory for `worker run` and `restore` (#55): a scope named in the --connectors file
// syncs through its configured GitHub, Confluence or MediaWiki connector; any other scope is a fixture scope.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AuthorityConfig } from '../authz.ts';
import { ConfluenceConnector, oauthToken, type ConfluenceConfig } from '../connectors/confluence.ts';
import { FixtureConnector } from '../connectors/fixture.ts';
import { GithubApi, GithubConnector, materialize, type GithubRepo } from '../connectors/github.ts';
import { MediaWikiConnector, type MediaWikiConfig } from '../connectors/mediawiki.ts';
import type { Connector } from '../connectors/port.ts';
import { adrDir, baseVersions, ingest, loadJson, pageSnapshot, uniqueLimitations, type Limitation, type Mappings, type Scenario } from '../ingest.ts';
import { runRecord } from '../ledger/port.ts';
import type { Corpus } from '../model.ts';
import { hid, PublicError, sha256, usageError } from '../util.ts';
import { runJob, type WorkerOptions } from './worker.ts';

/** Keyed by scope (the connector's instance). The token is read from the named environment variable, never the file. */
export type ConnectorConfig = Record<string, { tokenEnv: string } & (
  | ({ kind: 'confluence' } & ConfluenceConfig)
  | ({ kind: 'mediawiki' } & MediaWikiConfig)
  | { kind: 'github'; repos: GithubRepo[]; baseUrl?: string })>;

export function connectorFor(scope: string, fixture: string, work: string, config: ConnectorConfig = {}): Connector {
  const c = config[scope];
  if (!c) {
    const fx = FixtureConnector.fromFixture(fixture, work);
    // A typo must not sync an empty scope and report complete coverage (#107).
    if (!fx.scopes.includes(scope)) usageError(`unknown scope ${scope}: not a fixture scope (${fx.scopes.join(', ')}) and not in --connectors`);
    return fx;
  }
  const token = process.env[c.tokenEnv];
  if (!token) throw new PublicError('CONFIG', `Set ${c.tokenEnv} to the read-only token for scope ${scope}`);
  // shortcut: one static token per run (Confluence OAuth bearer, pre-minted GitHub installation token); add refresh when a run outlives one.
  if (c.kind === 'github') return new GithubConnector({ instance: scope, repos: c.repos, api: new GithubApi({ baseUrl: c.baseUrl, tokens: { token: async () => token } }) });
  if (c.kind === 'confluence') {
    const cx = new ConfluenceConnector(c, oauthToken(async () => token));
    if (cx.instance !== scope) throw new PublicError('CONFIG', `Confluence scope must be ${cx.instance}`);
    return cx;
  }
  if (c.kind === 'mediawiki') {
    const mw = new MediaWikiConnector(c, oauthToken(async () => token));
    if (mw.instance !== scope) throw new PublicError('CONFIG', `MediaWiki scope must be ${mw.instance}`);
    return mw;
  }
  throw new PublicError('CONFIG', `Unknown connector kind for scope ${scope}`);
}

/** Worker options for one scope; tenant, mappings and capture time (the scenario's asOf) come from the fixture directory unless given. */
export const scopeWorker = (fixture: string, ledger: WorkerOptions['ledger'], scope: string, work: string,
  o: { tombstoneLog?: string; connectors?: ConnectorConfig; tenant?: string; mappings?: string; scenario?: string } = {}): WorkerOptions => ({
  ledger, scope, connector: connectorFor(scope, fixture, work, o.connectors), tombstoneLog: o.tombstoneLog,
  tenant: o.tenant ?? loadJson<AuthorityConfig>(join(fixture, 'authority.json')).tenant,
  mappings: loadJson<Mappings>(o.mappings ?? join(fixture, 'mappings.json')), capturedAt: loadJson<Scenario>(o.scenario ?? join(fixture, 'scenario.json')).asOf,
});

/**
 * The run context review needs (#25) after a configured scope synced (#60). The scenario's GitHub baseline is
 * materialized at the synced commit and ingested, so Proofmesh code facts come from exactly the fetched blobs;
 * the scenario's Confluence target page version becomes the target snapshot. The context names its source by
 * the configuration file's digest and each connector's version, never a token; whichever scope syncs last
 * keeps the others' versions.
 */
export async function liveRunContext(o: WorkerOptions, config: ConnectorConfig, configFile: string, scenario: Scenario, work: string, limitations: Limitation[] = []): Promise<void> {
  const { ledger, tenant, scope } = o;
  const prev = await ledger.run(tenant);
  const versions = { ...prev?.versions, connectors: `${basename(configFile)} ${sha256(readFileSync(configFile))}`, [`connector:${scope}`]: o.connector.capabilities().version };
  const c = config[scope];
  const { baseline, target } = scenario;
  if (c.kind === 'github' && scope === baseline.instance) {
    if (!c.repos.some((r) => String(r.id) === baseline.repo)) throw new PublicError('CONFIG', `The scenario baseline repo must be the ID of a repository scope ${scope} selects`);
    const path = join(work, 'baseline');
    const m = await materialize(o.connector as GithubConnector, scope, Number(baseline.repo), path);
    if (m.upstream !== baseline.ref) throw new PublicError('CONFIG', `The scenario baseline ref must be the commit scope ${scope} synced (${m.upstream})`);
    const r = ingest({ git: [{ instance: scope, repo: baseline.repo, path, commits: [m.commit], as: m.upstream, adrs: adrDir(scenario) }], wikiExports: [], mappings: o.mappings, proofmeshDataDir: join(work, 'proofmesh'), capturedAt: o.capturedAt });
    // Scoped limitations other scopes' syncs recorded (wiki pages) carry over; run-wide lines are this context's own.
    const limitations = uniqueLimitations([...(prev?.limitations ?? []).filter((l) => l.about), ...r.limitations]);
    await ledger.write(tenant, r.corpus, runRecord({ ...r, limitations, versions: { ...versions, ...r.versions }, scenario, baselineCommit: m.upstream }));
    return;
  }
  const corpus: Corpus = { items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] };
  if (scope === target.instance) {
    // shortcut: Confluence pages carry no approval the connector reads, so the scenario's naming makes the target and its rows say approval "unknown"; read page status when one is supported.
    const rev = (await ledger.corpus(tenant)).revisions.find((x) => x.id === hid('rev', scope, target.page, target.version));
    if (rev) corpus.snapshots.push(pageSnapshot(scope, target.page, target.version, rev, 'target'));
  }
  await ledger.write(tenant, corpus, runRecord(prev ? { ...prev, corpus, scenario, versions } : {
    corpus, scenario, baselineCommit: baseline.ref, versions: { ...baseVersions(o.mappings), ...versions },
    limitations: [{ text: 'Synced by the ingestion worker: no Proofmesh code facts were extracted' }, ...limitations],
  }));
}

/** Reconcile each scope; one that did not finish a complete listing is a failure, so restore keeps the copy fenced. */
export async function reconcileScopes(scopes: string[], worker: (scope: string) => WorkerOptions): Promise<string[]> {
  const failures: string[] = [];
  for (const s of scopes) {
    const job = await runJob(worker(s), 'reconcile');
    // Read failures (oversize, forbidden) leave items hidden; only a truncated listing can leave a revoked item active.
    if (job.state !== 'done' || job.reasons.includes('truncated')) failures.push(`reconcile ${s}: ${job.state} (${job.reasons.join(',')})`);
  }
  return failures;
}
