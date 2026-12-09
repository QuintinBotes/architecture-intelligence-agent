// Issue #200 (ADR-012 amended): `--worktree` checks uncommitted changes as a commit archintel makes on HEAD. It is
// labelled as such, includes untracked files but not ignored ones, and leaves refs, the index and every file alone.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fixturePath } from '../src/ingest.ts';
import { git } from '../src/sources/git.ts';

let dir: string, repo: string;
const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
const state = () => [git(repo, ['status', '--porcelain', '--untracked-files=all', '--ignored']).toString(), git(repo, ['for-each-ref']).toString(),
  git(repo, ['rev-parse', 'HEAD']).toString(), readFileSync(join(repo, '.git', 'index')).toString('base64')];
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'archintel-worktree-'));
  repo = join(dir, 'mono');
  cpSync(fixturePath('import-rules', 'repo', 'A'), repo, { recursive: true });
  mkdirSync(join(repo, 'docs', 'adr'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'adr', '001-libs.md'), '---\nstatus: accepted\n---\n# Libs\n\n## Decision\n\nRule L-1 (MUST): Each `libs/*` is independent.\n');
  writeFileSync(join(repo, '.gitignore'), 'scratch/\n');
  git(repo, ['init', '-q']); git(repo, ['add', '-A']); git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'r']);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('--worktree checks an untracked file, labels the run, and leaves the checkout as it was', () => {
  mkdirSync(join(repo, 'scratch'));
  writeFileSync(join(repo, 'scratch', 'x.ts'), "import { b } from '../libs/ui/button';\n"); // ignored: never checked
  writeFileSync(join(repo, 'libs', 'db', 'new.ts'), "import { b } from '../ui/button';\nexport const x = b;\n");
  const was = state();
  const head = cli('check', '--repo', repo, '--format', 'facts');
  assert.equal(head.status, 0, head.stderr);
  assert.match(head.stderr, /only commit [0-9a-f]{12} is checked \(--worktree checks them\)/);

  const r = cli('check', '--repo', repo, '--worktree');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /check: the working tree is checked as commit [0-9a-f]{12} on HEAD [0-9a-f]{12}, made by archintel and on no branch/);
  const run = JSON.parse(r.stdout).runs[0];
  assert.match(run.properties.baselineLabel, /^mono@[0-9a-f]{12}\+worktree$/);
  assert.deepEqual(run.results.map((x: any) => [x.ruleId, x.level, x.locations[0].physicalLocation.artifactLocation.uri]), [['L-1', 'error', 'libs/db/new.ts']]);
  assert.deepEqual(state(), was, 'no ref, index entry or file changed');
});

test("a file only the user's own ignore file covers is no change and is never checked", () => {
  const xdg = join(dir, 'xdg');
  mkdirSync(join(xdg, 'git'), { recursive: true });
  writeFileSync(join(xdg, 'git', 'ignore'), '*.local.ts\n');
  rmSync(join(repo, 'libs', 'db', 'new.ts'));
  writeFileSync(join(repo, 'libs', 'db', 'secret.local.ts'), "import { b } from '../ui/button';\n");
  const env = { ...process.env, XDG_CONFIG_HOME: xdg };
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'check', '--repo', repo, '--worktree', '--format', 'facts'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).map((f: { ruleId: string; status: string }) => [f.ruleId, f.status]), [['L-1', 'pass']]);
  const plain = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'check', '--repo', repo], { encoding: 'utf8', env });
  assert.doesNotMatch(plain.stderr, /uncommitted changes/, 'not reported as a change either');
});

test('#205 a reused Proofmesh data directory gives the same results as a fresh one, and refuses another checkout', () => {
  writeFileSync(join(repo, 'libs', 'db', 'reuse.ts'), "import { b } from '../ui/button';\n");
  try {
    const pm = join(dir, 'pm');
    const results = (out: string) => JSON.parse(out).runs[0].results.map((x: any) => [x.ruleId, x.level, x.properties.baseline, x.locations?.[0]?.physicalLocation?.artifactLocation?.uri]);
    const cold = [cli('check', '--repo', repo).stdout, cli('check', '--repo', repo, '--worktree').stdout];
    const warm = [cli('check', '--repo', repo, '--proofmesh-data', pm).stdout, cli('check', '--repo', repo, '--worktree', '--proofmesh-data', pm).stdout];
    assert.deepEqual(warm.map(results), cold.map(results));
    assert.ok(readFileSync(join(pm, 'catalog.db')).length > 0, 'the directory is kept: it belongs to the caller');
    const other = join(dir, 'other', 'mono'); // same name, another checkout
    cpSync(repo, other, { recursive: true });
    assert.match(cli('check', '--repo', other, '--proofmesh-data', pm).stderr, /registers mono at another path; use one data directory per checkout/);
  } finally { rmSync(join(repo, 'libs', 'db', 'reuse.ts')); }
});

test('--worktree is for local mode only', () => {
  assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'p', '--worktree').stderr, /--adr-dir, --mappings, --worktree and --proofmesh-data need --repo/);
});

test('ADR-015 plugin Stop hook: opt-in, blocks once on a MUST failure the edit introduced, silent otherwise', () => {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'archintel'), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, '..', 'src', 'cli.ts')}" "$@"\n`, { mode: 0o755 });
  const hook = (env: Record<string, string>, input: object) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'integrations', 'claude-code', 'hooks', 'stop-check.mjs')],
    { encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ARCHINTEL_ADR_DIR: 'docs/adr', ...env } });
  rmSync(join(repo, 'libs', 'db', 'secret.local.ts'), { force: true });
  const on = { ARCHINTEL_STOP_HOOK: '1' }, stop = { hook_event_name: 'Stop', cwd: repo, stop_hook_active: false };
  assert.equal(hook(on, stop).stdout, '', 'a clean tree: nothing to check');
  writeFileSync(join(repo, 'libs', 'db', 'edit.ts'), "import { b } from '../ui/button';\nexport const y = b;\n");
  try {
    const r = hook(on, stop);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /- L-1 at libs\/db\/edit\.ts:1: Imports libs\/ui\/button\.ts \(static import\)\./);
    assert.equal(hook({}, stop).stdout, '', 'not opted in');
    assert.equal(hook(on, { ...stop, stop_hook_active: true }).stdout, '', 'never loops');
    assert.equal(hook({ ...on, ARCHINTEL_ADR_DIR: 'docs/none' }, stop).stdout, '', 'no accepted record: silent');
  } finally { rmSync(join(repo, 'libs', 'db', 'edit.ts')); }
});
