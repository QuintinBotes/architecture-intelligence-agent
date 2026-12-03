// One connector factory for `worker run` and `restore` (#55): a scope named in the --connectors file
// syncs through its configured GitHub or Confluence connector; any other scope is a fixture scope.
import { join } from 'node:path';
import type { AuthorityConfig } from '../authz.ts';
import { ConfluenceConnector, oauthToken, type ConfluenceConfig } from '../connectors/confluence.ts';
import { FixtureConnector } from '../connectors/fixture.ts';
import { GithubApi, GithubConnector, type GithubRepo } from '../connectors/github.ts';
import type { Connector } from '../connectors/port.ts';
import { loadJson, type Mappings, type Scenario } from '../ingest.ts';
import { PublicError } from '../util.ts';
import { runJob, type WorkerOptions } from './worker.ts';

/** Keyed by scope (the connector's instance). The token is read from the named environment variable, never the file. */
export type ConnectorConfig = Record<string, { tokenEnv: string } & (
  | ({ kind: 'confluence' } & ConfluenceConfig)
  | { kind: 'github'; repos: GithubRepo[]; baseUrl?: string })>;

export function connectorFor(scope: string, fixture: string, work: string, config: ConnectorConfig = {}): Connector {
  const c = config[scope];
  if (!c) return FixtureConnector.fromFixture(fixture, work);
  const token = process.env[c.tokenEnv];
  if (!token) throw new PublicError('CONFIG', `Set ${c.tokenEnv} to the read-only token for scope ${scope}`);
  // shortcut: one static token per run (Confluence OAuth bearer, pre-minted GitHub installation token); add refresh when a run outlives one.
  if (c.kind === 'github') return new GithubConnector({ instance: scope, repos: c.repos, api: new GithubApi({ baseUrl: c.baseUrl, tokens: { token: async () => token } }) });
  if (c.kind === 'confluence') {
    const cx = new ConfluenceConnector(c, oauthToken(async () => token));
    if (cx.instance !== scope) throw new PublicError('CONFIG', `Confluence scope must be ${cx.instance}`);
    return cx;
  }
  throw new PublicError('CONFIG', `Unknown connector kind for scope ${scope}`);
}

/** Worker options for one scope; tenant, mappings and capture time come from the fixture directory. */
export const scopeWorker = (fixture: string, ledger: WorkerOptions['ledger'], scope: string, work: string, o: { tombstoneLog?: string; connectors?: ConnectorConfig } = {}): WorkerOptions => ({
  ledger, scope, connector: connectorFor(scope, fixture, work, o.connectors), tombstoneLog: o.tombstoneLog,
  tenant: loadJson<AuthorityConfig>(join(fixture, 'authority.json')).tenant,
  mappings: loadJson<Mappings>(join(fixture, 'mappings.json')), capturedAt: loadJson<Scenario>(join(fixture, 'scenario.json')).asOf,
});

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
