// Issue #131, ADR-012: `archintel check --repo <dir>` checks one checkout at HEAD against its own accepted decision
// records, as the only principal, through the ordinary authorized path, with a temporary ledger.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, ingestLocal } from '../src/demo.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import { buildFixtureRepo, git } from '../src/sources/git.ts';
import { check } from '../src/workflows/check.ts';

let dir: string, repo: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'archintel-localtest-'));
  repo = join(dir, 'shop');
  buildFixtureRepo(fixturePath('git-adr'), repo);
});
after(() => rmSync(dir, { recursive: true, force: true }));
const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
const mappings = fixturePath('git-adr', 'mappings.json');

test('check --repo: SARIF for local/<repo> at HEAD, the same rule statuses as the governed run, exit 0 when nothing due fails', async () => {
  const out = join(dir, 'out.sarif');
  const r = cli('check', '--repo', repo, '--mappings', mappings, '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /check: 0 failing, 1 not yet due or not MUST, 2 to review, 0 passing, 0 waived/);
  const run = JSON.parse(readFileSync(out, 'utf8')).runs[0];
  assert.equal(run.properties.baselineScope, 'local/shop');
  assert.match(run.properties.baselineLabel, /^shop@[0-9a-f]{12}$/);
  // The same rows a fixture principal gets on the same sources.
  const governed = await ingestFixture(fixturePath('git-adr'));
  try {
    const g = await check({ ingest: governed.ingest, authority: governed.authority, principal: governed.authority.principal('reviewer') });
    assert.deepEqual(run.results.map((x: { properties: { classification: string } }) => x.properties.classification), (g.sarif as any).runs[0].results.map((x: any) => x.properties.classification));
    assert.deepEqual(run.tool.driver.rules.map((x: any) => x.properties.baselineStatus), g.rules.map((x) => x.status));
  } finally { await governed.cleanup(); }
});

test('local mode refuses a shared ledger or another identity; its options need --repo', () => {
  for (const [flag, value] of [['--ledger', 'L'], ['--authority', 'A'], ['--principal', 'p'], ['--token', 't'], ['--tombstones', 'x']]) {
    const r = cli('check', '--repo', repo, flag, value);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`--repo checks one checkout on its own; ${flag} is for a shared ledger`));
  }
  assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'p', '--adr-dir', 'docs/adr').stderr, /--adr-dir, --mappings, --worktree and --proofmesh-data need --repo/);
  assert.notEqual(cli('serve', '--repo', repo).status, 0, 'never served');
  assert.notEqual(cli('mcp', '--repo', repo).status, 0, 'never served');
});

test('no accepted decision record under the directory is said plainly', () => {
  const r = cli('check', '--repo', repo, '--adr-dir', 'docs/none');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /No accepted decision record with a Decision section under docs\/none\/ at [0-9a-f]{12}/);
});

test('a dirty tree is reported, only the commit is checked, and nothing is written to the checkout or left behind', async () => {
  appendFileSync(join(repo, 'checkout', 'pay.py'), '\n# local edit\n');
  try {
    const r = cli('check', '--repo', repo, '--mappings', mappings, '--format', 'facts');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /uncommitted changes; only commit [0-9a-f]{12} is checked/);
    assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=all', '--ignored']).toString().trim(), 'M checkout/pay.py', 'no file added to the checkout');
    const local = await ingestLocal(repo, 'docs/adr', loadJson<Mappings>(mappings));
    assert.equal(local.dirty, true);
    assert.ok(local.ledger.startsWith(tmpdir()) && existsSync(local.ledger) && existsSync(local.authority));
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(local.authority, 'utf8')).principals), ['local'], 'one principal');
    local.cleanup();
    assert.ok(!existsSync(local.ledger) && !existsSync(local.authority), 'the temporary ledger is removed');
  } finally { git(repo, ['checkout', '-q', '--', 'checkout/pay.py']); }
});
