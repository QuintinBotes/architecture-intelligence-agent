// Issue #191: `archintel suggest` drafts a Proposed record of import rules that hold at HEAD. Each sentence is one md2
// reads, holds under `check` once a person accepts the record, and the draft itself is no rule.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { extractMarkdown } from '../src/extract/adr.ts';
import { fixturePath } from '../src/ingest.ts';
import { git } from '../src/sources/git.ts';

let dir: string, repo: string;
const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
const commit = (msg: string) => { git(repo, ['add', '-A']); git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', msg]); };
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'archintel-suggest-'));
  repo = join(dir, 'mono');
  cpSync(fixturePath('import-rules', 'repo', 'A'), repo, { recursive: true });
  git(repo, ['init', '-q']);
  commit('fixture');
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('suggest drafts only rules that hold; accepted, check passes them; the draft alone is no rule', () => {
  const draft = join(dir, 'draft.md');
  const r = cli('suggest', '--repo', repo, '--modules', 'libs/*', '--out', draft);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /suggest: 6 rules hold, 0 not suggested/);
  const text = readFileSync(draft, 'utf8');
  const md = extractMarkdown(text);
  assert.equal(md.frontmatter.status, 'proposed');
  assert.deepEqual(md.uninterpreted, {});
  // Importers outside the modules are named by their top-level directory.
  const rules = ['Each `libs/*` is free of import cycles.', 'Each `libs/*` is independent.', '`libs/**` does not import dev dependencies.', ...['db', 'db-client', 'ui'].map((m) => `\`libs/${m}/**\` is imported only by \`apps/**\`.`)];
  assert.deepEqual(md.statements.map((s) => s.text), rules);

  mkdirSync(join(repo, 'docs', 'adr'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'adr', '001-libs.md'), text);
  commit('draft');
  assert.match(cli('check', '--repo', repo).stderr, /No accepted decision record/, 'a Proposed draft forms no target');

  writeFileSync(join(repo, 'docs', 'adr', '001-libs.md'), text.replace('status: proposed', 'status: accepted'));
  commit('accept');
  const c = cli('check', '--repo', repo, '--format', 'facts');
  assert.equal(c.status, 0, c.stderr);
  const facts = JSON.parse(c.stdout) as { rule: string; status: string }[];
  assert.equal(facts.length, rules.length);
  assert.ok(facts.every((f) => f.status === 'pass'), JSON.stringify(facts));
});

test('a cycle or a partly read file keeps a rule out, with the reason; --modules must be dir/*', () => {
  const r = cli('suggest', '--repo', repo, '--modules', 'pkgs/*');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /- Each `pkgs\/\*` is free of import cycles: import cycle among pkgs\/a, pkgs\/b: 2 modules import each other in a cycle: /);
  assert.match(r.stdout, /- `pkgs\/c\/\*\*`: Nothing outside them imports them/);
  const apps = cli('suggest', '--repo', repo, '--modules', 'apps/*');
  assert.match(apps.stdout, /<!-- No candidate holds at this commit\. -->/);
  assert.match(apps.stdout, /- Each `apps\/\*` is free of import cycles: 2 matching files were not read in full for imports \(apps\/api\/app\.py, apps\/web\/src\/main\.ts\)/);
  // #209: main.ts imports declared react and undeclared left-pad, so its package allowlist stays open.
  assert.match(apps.stdout, /- `apps\/web\/\*\*` may only import packages `react`: 1 matching file was not read in full for imports \(apps\/web\/src\/main\.ts\)/);
  assert.match(cli('suggest', '--repo', repo, '--modules', 'libs').stderr, /--modules must be a directory followed by \/\*/);
  assert.match(cli('suggest', '--repo', repo, '--modules', 'nowhere/*').stderr, /No directory under nowhere holds a file/);
});

test('the same tree at another commit gives the same text: cited imports are ordered by site, not by claim ID', () => {
  const body = () => cli('suggest', '--repo', repo, '--modules', 'pkgs/*').stdout.replace(/[0-9a-f]{12}/g, 'COMMIT');
  const before = body();
  git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'empty']);
  assert.equal(body(), before);
  assert.match(before, /pkgs\/a\/index\.ts imports pkgs\/b\/index\.ts; pkgs\/b\/index\.ts imports pkgs\/a\/index\.ts/, 'by importing file');
});

test('#209 a package allowlist per module, by package name and with built-ins as node:*', () => {
  const r2 = join(dir, 'pkgs');
  mkdirSync(join(r2, 'src', 'a'), { recursive: true }); mkdirSync(join(r2, 'src', 'b'));
  writeFileSync(join(r2, 'package.json'), JSON.stringify({ name: 'x', dependencies: { lodash: '4' }, devDependencies: { vitest: '1' } }));
  mkdirSync(join(r2, 'src', 'c'));
  writeFileSync(join(r2, 'src', 'c', 'z.spec.ts'), "import { it } from 'vitest';\nexport const z = it;\n");
  writeFileSync(join(r2, 'src', 'a', 'x.ts'), "import fp from 'lodash/fp';\nimport { readFileSync } from 'node:fs';\nexport const x = [fp, readFileSync];\n");
  writeFileSync(join(r2, 'src', 'b', 'y.ts'), "import { x } from '../a/x';\nexport const y = x;\n");
  git(r2, ['init', '-q']); git(r2, ['add', '-A']); git(r2, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x']);
  const r = cli('suggest', '--repo', r2, '--modules', 'src/*');
  assert.equal(r.status, 0, r.stderr);
  const md = extractMarkdown(r.stdout);
  assert.deepEqual(md.uninterpreted, {});
  assert.ok(md.statements.some((st) => st.text === '`src/a/**` may only import packages `lodash` and `node:*`.'), r.stdout);
  assert.ok(!md.statements.some((st) => st.text.startsWith('`src/b/**` may only import packages')), 'no package, no allowlist');
  assert.match(r.stdout, /- `src\/\*\*` does not import dev dependencies: src\/c\/z\.spec\.ts imports dev dependencies: Imports package vitest \(static import\), only a devDependency in package\.json\./);
});
