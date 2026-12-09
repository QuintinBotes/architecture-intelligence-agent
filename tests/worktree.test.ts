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

test('--worktree is for local mode only', () => {
  assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'p', '--worktree').stderr, /--adr-dir, --mappings and --worktree need --repo/);
});
