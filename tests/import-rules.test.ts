// Issue #126: "<glob> does not import <glob>" rules over the file-to-file imports Proofmesh resolves. A violation
// cites the import; "holds" is concluded only from files whose imports were read in full; rows stay bounded.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { compare, cuts, globRegExp } from '../src/analysis.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { importReadStatus } from '../src/extract/proofmesh.ts';
import { fixturePath } from '../src/ingest.ts';
import { scenarioSnapshots } from '../src/packet.ts';
import { git } from '../src/sources/git.ts';
import { check } from '../src/workflows/check.ts';

let run: FixtureRun;
before(async () => { run = await ingestFixture(fixturePath('import-rules')); });
after(async () => { await run.cleanup(); });
const ctx = () => ({ ingest: run.ingest, authority: run.authority, principal: run.authority.principal('reviewer') });
const claims = (predicate: string) => run.ingest.corpus.claims.filter((k) => k.predicate === predicate);

test('md2: an import rule is one sentence of two path globs, with or without a rule ID', () => {
  const md = extractMarkdown(['## Decision', '', 'Rule IMP-1 (MUST): `apps/web/**` does not import `libs/db/**`.', 'libs/** does not import apps/**.', 'Apps rarely import libs.', '`apps/report/**` does not import `libs/db/**` except type-only imports.'].join('\n'));
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object, s.ruleId, s.settings]), [
    ['apps/web/**', 'forbids-import', 'libs/db/**', 'IMP-1', undefined], ['libs/**', 'forbids-import', 'apps/**', undefined, undefined],
    ['apps/report/**', 'forbids-import', 'libs/db/**', undefined, { except: 'type_only' }],
  ]);
});

test('#148 md2: an allowlist, independent siblings and layers; a list is `a, b and c`', () => {
  const md = extractMarkdown(['## Decision', '',
    '`apps/admin/**` may only import `libs/db-client/**`, `libs/ui/**` and `libs/log/**`.',
    'Each `apps/*` is independent.',
    'Layers, top to bottom: `apps/**`, `domain/**` and `libs/**`.',
    'Layers, top to bottom: `apps/**`.', // one layer is no rule
    'Each `pkgs/*` is free of import cycles.',
  ].join('\n'));
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object]), [
    ['apps/admin/**', 'allows-imports', 'libs/db-client/**, libs/ui/**, libs/log/**'],
    ['apps/*', 'independent', 'apps/*'],
    ['apps/**', 'layers', 'apps/**, domain/**, libs/**'],
    ['pkgs/*', 'acyclic', 'pkgs/*'],
  ]);
  assert.deepEqual(md.uninterpreted, { Decision: 1 });
});

test('a glob: `*` is one segment, `**/` any number, a trailing `**` anything below', () => {
  assert.ok(globRegExp('apps/web/**').test('apps/web/src/main.ts'));
  assert.ok(!globRegExp('apps/web/**').test('apps/webx/main.ts'));
  assert.ok(globRegExp('apps/**/main.ts').test('apps/main.ts') && globRegExp('apps/**/main.ts').test('apps/web/src/main.ts'));
  assert.ok(!globRegExp('apps/*/main.ts').test('apps/web/src/main.ts'));
});

test('ingest: an imports claim per resolved repository import, citing it; an imports-read per file a language adapter read', () => {
  const imp = claims('imports').map((k) => [k.subject, k.object, k.kind, k.attrs.kind, k.evidence.length]).sort();
  assert.deepEqual(imp, [
    ['path:apps/admin/src/page.ts', 'path:libs/db-client/index.ts', 'observed', 'static', 1],
    ['path:apps/admin/src/page.ts', 'path:libs/ui/button.ts', 'observed', 'static', 1],
    ['path:apps/report/src/view.ts', 'path:libs/db/types.ts', 'observed', 'type_only', 1],
    ['path:apps/web/src/main.ts', 'path:libs/db/index.ts', 'observed', 'static', 1],
    ['path:pkgs/a/index.ts', 'path:pkgs/b/index.ts', 'observed', 'static', 1],
    ['path:pkgs/b/index.ts', 'path:pkgs/a/index.ts', 'observed', 'static', 1],
    ['path:pkgs/c/index.ts', 'path:pkgs/a/index.ts', 'observed', 'static', 1],
  ]);
  const span = run.ingest.corpus.spans.find((s) => s.id === claims('imports').find((k) => k.object === 'path:libs/db/index.ts')!.evidence[0])!;
  assert.deepEqual(span.selector.lines, [1, 1], 'the import line');
  // A declared package (react) is read since proofmesh#1285; one the manifest does not declare (left-pad) and Python imports leave the file partial;
  // a manifest is read and has no imports (`none`, #176), and so is prose no adapter reads (README.md, proofmesh#1297): neither takes part in any rule.
  assert.deepEqual(Object.fromEntries(claims('imports-read').map((k) => [k.subject, k.object])), {
    'path:apps/admin/src/page.ts': 'read', 'path:apps/api/app.py': 'partial', 'path:apps/report/src/view.ts': 'read', 'path:apps/web/src/main.ts': 'partial',
    'path:libs/db-client/index.ts': 'read', 'path:package.json': 'none', 'path:README.md': 'none', 'path:libs/db/index.ts': 'read', 'path:libs/db/types.ts': 'read', 'path:libs/ui/button.ts': 'read',
    'path:pkgs/a/index.ts': 'read', 'path:pkgs/b/index.ts': 'read', 'path:pkgs/c/index.ts': 'read',
  });
});

test('gap rows: a violation per import, one held row, one row for files not read in full, an unmatched glob not comparable', () => {
  const ids = scenarioSnapshots(run.ingest, run.ingest.corpus);
  const rows = compare(run.ingest.corpus, ids.baseline!, ids.target!, run.ingest.scenario.asOf);
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'apps/report/src/view.ts imports libs/db/**', 1], // IMP-2; #178: one row per importing file and target group
    ['changed', 'apps/report/src/view.ts imports outside libs/ui/**', 1], // IMP-3 (#148 allowlist)
    ['changed', 'apps/web/src/main.ts imports libs/db/**', 1],
    ['changed', 'import cycle among pkgs/a, pkgs/b', 2], // #149: pkgs/c imports a but is in no cycle
    ['retained', 'apps/admin/** does not import libs/db/**', 1],
    ['retained', 'apps/admin/** may only import libs/db-client/**, libs/ui/**', 1],
    ['retained', 'apps/report/** does not import libs/db/** except type-only imports', 1],
    ['retained', 'each apps/* is independent', 2],
    ['retained', 'each libs/* is free of import cycles', 4],
    ['retained', 'layers, top to bottom: apps/**, libs/**', 6],
    ['retained', 'libs/** does not import apps/**', 4],
    ['not-comparable', 'apps/api/** does not import libs/db/**: files not read in full', 1],
    ['not-comparable', 'apps/web/** does not import libs/db/**: files not read in full', 1],
    ['not-comparable', 'each apps/* is independent: files not read in full', 2],
    ['not-comparable', 'layers, top to bottom: apps/**, libs/**: files not read in full', 2],
    ['not-comparable', 'services/** does not import libs/**', 0],
  ]);
  const v = rows[2];
  assert.equal(v.baseline.text, 'Imports libs/db/index.ts (static import).');
  assert.match(v.verdict, /^Not satisfied in source\. Target date has passed\.$/);
  assert.equal(rows[0].baseline.text, 'Imports libs/db/types.ts (type-only import).', '#151: without the exception, a type-only import breaks the rule');
  assert.match(rows[4].baseline.text, /among 1 read in full/, 'the db-client lookalike is not libs\/db');
  assert.equal(rows[3].baseline.text, '2 modules import each other in a cycle: pkgs/a/index.ts imports pkgs/b/index.ts; pkgs/b/index.ts imports pkgs/a/index.ts.');
  assert.match(rows[3].nextAction, /^Removing pkgs\/b → pkgs\/a \(1 import\) would end it \(a greedy estimate, not the minimum\)\. Ask the owners/, '#212: ties by name; the heavier edge is kept');
});

test('check: the due MUST violation fails the run; partial files keep a rule unverifiable; paths scope the rules files', async () => {
  const r = await check(ctx());
  assert.deepEqual([r.errors, r.warnings, r.passed, r.review], [2, 2, 7, 5], 'IMP-2 and IMP-3 are SHOULD: warnings; the due cycle is an error');
  assert.deepEqual(r.rules.map((x) => [x.paths.join(' '), x.status]).sort(), [
    ['apps/** libs/**', 'unverifiable'], ['apps/**', 'unverifiable'], ['apps/admin/**', 'holds'], ['apps/admin/**', 'holds'], ['apps/api/**', 'unverifiable'],
    ['apps/report/**', 'aspirational'], ['apps/report/**', 'aspirational'], ['apps/report/**', 'holds'], ['apps/web/**', 'aspirational'], ['libs/**', 'holds'], ['libs/**', 'holds'], ['pkgs/**', 'aspirational'], ['services/**', 'unverifiable'],
  ], 'a layers rule governs every layer; independence governs its whole directory');
  assert.equal(r.rules.find((x) => x.paths[0] === 'apps/web/**')!.ruleId, 'IMP-1');
  assert.deepEqual(r.rules.find((x) => x.ruleId === 'IMP-1')!.locations, ['apps/web/src/main.ts#L1-L1', 'apps/web/src/main.ts#L1-L5'], 'the violating import, and the file read only in part');
});

test('inbound allowlist (import-linter `protected`, ArchUnit `onlyBeAccessed`): only the listed paths import the subject', () => {
  const md = extractMarkdown(['## Decision', '', 'Rule IN-1 (MUST): `libs/db/**` is imported only by `libs/db-client/**` and `apps/admin/**`.'].join('\n'));
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object, s.ruleId]), [['libs/db/**', 'allows-importers', 'libs/db-client/**, apps/admin/**', 'IN-1']]);
  // Two target claims beside ADR-93's own, on the same record revision.
  const corpus = run.ingest.corpus, ids = scenarioSnapshots(run.ingest, corpus);
  const base = corpus.claims.find((k) => k.predicate === 'forbids-import' && k.attrs.ruleId === 'IMP-1')!;
  const rule = (id: string, subject: string, object: string) => ({ ...base, id, subject: `path:${subject}`, predicate: 'allows-importers', object, attrs: { ...base.attrs, ruleId: id } });
  const added = [rule('in-1', 'libs/db/**', 'libs/db-client/**'), rule('in-2', 'libs/ui/**', 'apps/admin/**'), rule('in-3', 'services/**', 'apps/**')];
  const rows = compare({ ...corpus, claims: [...corpus.claims, ...added] }, ids.baseline!, ids.target!, run.ingest.scenario.asOf)
    .filter((r) => r.target.claimIds.some((id) => id.startsWith('in-')));
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'apps/report/src/view.ts imports libs/db/**', 1],
    ['changed', 'apps/web/src/main.ts imports libs/db/**', 1],
    ['retained', 'libs/ui/** is imported only by apps/admin/**', 7], // every other file a language adapter read
    ['not-comparable', 'libs/db/** is imported only by libs/db-client/**: files not read in full', 2],
    ['not-comparable', 'libs/ui/** is imported only by apps/admin/**: files not read in full', 2],
    ['not-comparable', 'services/** is imported only by apps/**', 0], // the protected path matches no file
  ]);
  assert.match(rows[2].baseline.text, /^No file outside libs\/ui\/\*\* and apps\/admin\/\*\* imports a file matching libs\/ui\/\*\*, among 7 read in full\.$/);
  assert.match(rows[3].baseline.text, /apps\/api\/app\.py, apps\/web\/src\/main\.ts/, 'manifests are no importers; partly read code is');
});

test('#168 transitive: "does not reach" cites one import per hop; it holds only when every file reached was read in full', () => {
  assert.deepEqual(extractMarkdown('## Decision\n\nRule R-1 (MUST): `apps/**` does not reach `libs/db/**`.').statements.map((s) => [s.subject, s.predicate, s.object]), [['apps/**', 'forbids-reach', 'libs/db/**']]);
  const corpus = run.ingest.corpus, ids = scenarioSnapshots(run.ingest, corpus);
  const base = corpus.claims.find((k) => k.predicate === 'forbids-import' && k.attrs.ruleId === 'IMP-1')!;
  const rule = (id: string, subject: string, object: string) => ({ ...base, id, subject: `path:${subject}`, predicate: 'forbids-reach', object, attrs: { ...base.attrs, ruleId: id } });
  const added = [rule('re-1', 'pkgs/c/**', 'pkgs/b/**'), rule('re-2', 'pkgs/b/**', 'pkgs/c/**'), rule('re-3', 'apps/web/**', 'pkgs/**')];
  const rows = compare({ ...corpus, claims: [...corpus.claims, ...added] }, ids.baseline!, ids.target!, run.ingest.scenario.asOf)
    .filter((r) => r.target.claimIds.some((id) => id.startsWith('re-')));
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'pkgs/c/index.ts reaches pkgs/b/index.ts', 2], // no direct import: c imports a, a imports b
    ['retained', 'apps/web/** does not reach pkgs/**', 1], // libs/db/index.ts, reached and read in full
    ['retained', 'pkgs/b/** does not reach pkgs/c/**', 2], // b and a, everything reached
    ['not-comparable', 'apps/web/** does not reach pkgs/**: files not read in full', 1], // main.ts: an unresolved import could reach it
  ]);
  assert.equal(rows[0].baseline.text, 'Reaches pkgs/b/index.ts through 2 imports: pkgs/c/index.ts imports pkgs/a/index.ts; pkgs/a/index.ts imports pkgs/b/index.ts.');
});

test('#167 entry point: from outside a module only its entry file is imported; inside it, any file', () => {
  assert.deepEqual(extractMarkdown('## Decision\n\nRule E-1 (SHOULD): Each `libs/*` is imported only through its `index.ts`.').statements.map((s) => [s.subject, s.predicate, s.object]), [['libs/*', 'entry-point', 'index.ts']]);
  const corpus = run.ingest.corpus, ids = scenarioSnapshots(run.ingest, corpus);
  const base = corpus.claims.find((k) => k.predicate === 'forbids-import' && k.attrs.ruleId === 'IMP-1')!;
  const rule = (id: string, subject: string) => ({ ...base, id, subject: `path:${subject}`, predicate: 'entry-point', object: 'index.ts', attrs: { ...base.attrs, ruleId: id } });
  const added = [rule('en-1', 'libs/*'), rule('en-2', 'pkgs/*'), rule('en-3', 'services/*')];
  const rows = compare({ ...corpus, claims: [...corpus.claims, ...added] }, ids.baseline!, ids.target!, run.ingest.scenario.asOf)
    .filter((r) => r.target.claimIds.some((id) => id.startsWith('en-')));
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'apps/admin/src/page.ts imports libs/ui', 1], // the target module
    ['changed', 'apps/report/src/view.ts imports libs/db', 1], // libs/db/index.ts from web and libs/db-client/index.ts from admin pass
    ['retained', 'each pkgs/* is imported only through its index.ts', 9],
    ['not-comparable', 'each libs/* is imported only through its index.ts: files not read in full', 2],
    ['not-comparable', 'each pkgs/* is imported only through its index.ts: files not read in full', 2],
    ['not-comparable', 'each services/* is imported only through its index.ts', 0],
  ]);
});

test('#195 package rules: a declared package import breaks it, citing the import; a partly read file stays open', () => {
  const md = extractMarkdown(['## Decision', '',
    'Rule P-1 (MUST): `domain/**` does not import package `express`.',
    '`domain/**` does not import packages `express`, `typeorm` and `@nestjs/*` except type-only imports.',
    '`libs/**` does not import package node:*.',
    '`domain/**` may only import packages `zod` and `node:*`.',
  ].join('\n'));
  assert.deepEqual(md.uninterpreted, {});
  assert.deepEqual(md.statements.map((s) => [s.subject, s.predicate, s.object, s.settings]), [
    ['domain/**', 'forbids-package', 'express', undefined], ['domain/**', 'forbids-package', 'express, typeorm, @nestjs/*', { except: 'type_only' }], ['libs/**', 'forbids-package', 'node:*', undefined],
    ['domain/**', 'allows-packages', 'zod, node:*', undefined],
  ]);
  // Declared `react` is a package import; undeclared `left-pad` stays unresolved, so main.ts is read only in part.
  assert.deepEqual(claims('imports-package').map((k) => [k.subject, k.object, k.attrs.kind]), [['path:apps/web/src/main.ts', 'package:react', 'static']]);
  assert.ok(!claims('imports').some((k) => k.object.startsWith('package:')), 'no path rule sees a package');
  const corpus = run.ingest.corpus, ids = scenarioSnapshots(run.ingest, corpus);
  const base = corpus.claims.find((k) => k.predicate === 'forbids-import' && k.attrs.ruleId === 'IMP-1')!;
  const rule = (id: string, subject: string, object: string) => ({ ...base, id, subject: `path:${subject}`, predicate: 'forbids-package', object, attrs: { ...base.attrs, ruleId: id } });
  const added = [rule('pk-1', 'apps/web/**', 'react'), rule('pk-2', 'apps/admin/**', 'react'), rule('pk-3', 'apps/web/**', 'lodash, @scope/*')];
  const rows = compare({ ...corpus, claims: [...corpus.claims, ...added] }, ids.baseline!, ids.target!, run.ingest.scenario.asOf)
    .filter((r) => r.target.claimIds.some((id) => id.startsWith('pk-')));
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'apps/web/src/main.ts imports react', 1],
    ['retained', 'apps/admin/** does not import package react', 1],
    ['not-comparable', 'apps/web/** does not import package lodash, @scope/*: files not read in full', 1], // left-pad could be anything
    ['not-comparable', 'apps/web/** does not import package react: files not read in full', 1],
  ]);
  assert.equal(rows[0].baseline.text, 'Imports package react (static import).');
});

test('#195 package rules end to end: a subpath, a scoped wildcard, node built-ins and the type-only exception', () => {
  const repo = mkdtempSync(join(tmpdir(), 'archintel-pkg-'));
  try {
    mkdirSync(join(repo, 'src')); mkdirSync(join(repo, 'docs', 'adr'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'x', dependencies: { lodash: '4', '@nestjs/common': '10' } }));
    writeFileSync(join(repo, 'src', 'a.ts'), "import fp from 'lodash/fp';\nimport { Injectable } from '@nestjs/common';\nimport { readFileSync } from 'node:fs';\nexport type { Foo } from 'lodash';\nexport const a = [fp, Injectable, readFileSync];\n");
    writeFileSync(join(repo, 'docs', 'adr', '001-packages.md'), ['---', 'status: accepted', '---', '# Packages', '', '## Decision', '',
      'Rule P-1 (MUST): `src/**` does not import package `lodash`.', 'Rule P-2 (MUST): `src/**` does not import package `lodash` except type-only imports.',
      'Rule P-3 (MUST): `src/**` does not import package `@nestjs/*`.', 'Rule P-4 (MUST): `src/**` does not import package `node:*`.', 'Rule P-5 (MUST): `src/**` does not import packages `express` and `@other/*`.',
      // #207: allowlists of packages.
      'Rule P-6 (MUST): `src/**` may only import packages `lodash` and `node:*`.', 'Rule P-7 (MUST): `src/**` may only import packages `lodash`, `@nestjs/*` and `node:*`.',
      'Rule P-8 (MUST): `src/**` may only import packages `@nestjs/*` and `node:*` except type-only imports.', ''].join('\n'));
    git(repo, ['init', '-q']); git(repo, ['add', '-A']); git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x']);
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'check', '--repo', repo, '--format', 'facts'], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).map((f: { ruleId: string; status: string }) => [f.ruleId, f.status]).sort(), [['P-1', 'fail'], ['P-2', 'fail'], ['P-3', 'fail'], ['P-4', 'fail'], ['P-5', 'pass'], ['P-6', 'fail'], ['P-7', 'pass'], ['P-8', 'fail']]);
    const sarif = JSON.parse(spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'check', '--repo', repo], { encoding: 'utf8' }).stdout);
    const text = (id: string) => sarif.runs[0].results.filter((x: { ruleId: string }) => x.ruleId === id).map((x: { properties: { baseline: string } }) => x.properties.baseline).join(' ');
    assert.match(text('P-1'), /^2 imports: (?=.*package lodash\/fp \(static import\))(?=.*package lodash \(type-only import\))/);
    assert.match(text('P-2'), /Imports package lodash\/fp \(static import\)\./);
    assert.doesNotMatch(text('P-2'), /type-only/);
    assert.equal(text('P-6'), 'Imports package @nestjs/common (static import).');
    assert.equal(text('P-8'), 'Imports package lodash/fp (static import).', 'the type-only lodash import is excepted');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('#212 cycle cuts: heavier module edges are kept, the lighter ones that close a cycle are named', () => {
  const w = new Map([['a\0b', 3], ['b\0a', 1], ['b\0c', 2], ['c\0a', 2], ['c\0d', 9]]);
  assert.equal(cuts(new Set(['a', 'b', 'c']), w), 'Removing c → a (2 imports), b → a (1 import) would end it (a greedy estimate, not the minimum).', 'an edge leaving the cycle is not considered');
  assert.equal(cuts(new Set(['a', 'b']), new Map([['a\0b', 1], ['b\0a', 5]])), 'Removing a → b (1 import) would end it (a greedy estimate, not the minimum).');
});

test('#214 ignoring: an ignored file takes no part in an import rule, and the rule says what it ignores', () => {
  const md = extractMarkdown(['## Decision', '',
    'Each `pkgs/*` is free of import cycles, ignoring `pkgs/b/**`.',
    'Rule X-1 (MUST): `apps/**` does not import `libs/db/**` except type-only imports, ignoring `**/*.spec.ts` and `apps/web/**`.',
    'checkout calls settlement, ignoring `x/**`.', // not an import rule: not read
  ].join('\n'));
  assert.deepEqual(md.statements.map((s) => [s.predicate, s.subject, s.settings]), [
    ['acyclic', 'pkgs/*', { ignore: 'pkgs/b/**' }], ['forbids-import', 'apps/**', { except: 'type_only', ignore: '**/*.spec.ts, apps/web/**' }],
  ]);
  assert.deepEqual(md.uninterpreted, { Decision: 1 });
  const corpus = run.ingest.corpus, ids = scenarioSnapshots(run.ingest, corpus);
  const base = corpus.claims.find((k) => k.predicate === 'forbids-import' && k.attrs.ruleId === 'IMP-1')!;
  const rule = (id: string, predicate: string, subject: string, object: string, ignore: string) => ({ ...base, id, subject: `path:${subject}`, predicate, object, attrs: { ...base.attrs, ruleId: id, ignore } });
  const added = [rule('ig-1', 'acyclic', 'pkgs/*', 'pkgs/*', 'pkgs/b/**'), rule('ig-2', 'forbids-import', 'apps/**', 'libs/db/**', 'apps/web/**, apps/report/**')];
  const rows = compare({ ...corpus, claims: [...corpus.claims, ...added] }, ids.baseline!, ids.target!, run.ingest.scenario.asOf)
    .filter((r) => r.target.claimIds.some((id) => id.startsWith('ig-')));
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['retained', 'apps/** does not import libs/db/**, ignoring apps/web/**, apps/report/**', 1], // admin; web and report's violations are out
    ['retained', 'each pkgs/* is free of import cycles, ignoring pkgs/b/**', 2], // no cycle without pkgs/b
    ['not-comparable', 'apps/** does not import libs/db/**, ignoring apps/web/**, apps/report/**: files not read in full', 1], // app.py; main.ts is ignored
  ]);
});

test('#176 import read status: code read or partial; no imports only where Proofmesh read the file or knows it is prose, data or binary', () => {
  const cases: [string | undefined, string | null, string | undefined][] = [
    ['complete', null, 'complete'], ['partial', null, 'partial'],
    ['unsupported', null, 'unsupported'], // a manifest or workflow an adapter read
    ['unsupported', 'no_adapter:.md', 'unsupported'], // proofmesh#1297: prose no adapter reads cannot import code
    ['unsupported', 'templated:helm', undefined], // T010: nothing from a template
    ['unsupported', 'excluded:vendor', undefined], ['unsupported', 'no_adapter_run:python', undefined],
    ['not_run', 'no_adapter:.hs', undefined], // unread source: its imports are unknown
    [undefined, null, undefined],
  ];
  for (const [imports, detail, want] of cases) assert.equal(importReadStatus(imports, detail), want, `${imports} ${detail}`);
});

test('#216 a package the nearest declaring package.json lists only as a devDependency breaks "does not import dev dependencies"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-devdeps-'));
  try {
    const repo = join(dir, 'r'), w = (f: string, s: string) => { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), s); };
    w('package.json', JSON.stringify({ name: 'r', dependencies: { lodash: '4' }, devDependencies: { vitest: '1', '@vitest/expect': '1', lodash: '4' } }, null, 2));
    w('src/a.ts', "import { it } from 'vitest';\nimport { expect } from '@vitest/expect';\nexport const a = [it, expect];\n");
    w('src/b.ts', "import fp from 'lodash/fp';\nimport { readFileSync } from 'node:fs';\nimport type { Mock } from 'vitest';\nexport const b: [unknown, unknown, Mock?] = [fp, readFileSync];\n");
    w('pkg/package.json', JSON.stringify({ name: 'p', dependencies: { vitest: '1' } })); // nearer, and a dependency here
    w('pkg/src/c.ts', "import { it } from 'vitest';\nexport const c = it;\n");
    w('src/a.spec.ts', "import { it } from 'vitest';\nexport const s = it;\n");
    w('docs/adr/001.md', ['---', 'status: accepted', '---', '# Deps', '', '## Decision', '',
      'Rule D-1 (MUST): `src/**` does not import dev dependencies, ignoring `**/*.spec.ts`.',
      'Rule D-2 (MUST): `pkg/**` does not import dev dependencies.',
      'Rule D-3 (MUST): `src/b.ts` does not import dev dependencies except type-only imports.', ''].join('\n'));
    git(repo, ['init', '-q']); git(repo, ['add', '-A']); git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'r']);
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'check', '--repo', repo], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    const results = JSON.parse(r.stdout).runs[0].results.map((x: any) => [x.ruleId, x.level, x.locations?.[0]?.physicalLocation?.artifactLocation?.uri, x.properties.baseline]);
    assert.deepEqual(results.filter((x: string[]) => x[1] === 'error'), [
      ['D-1', 'error', 'src/a.ts', '2 imports: package @vitest/expect (static import), only a devDependency in package.json; package vitest (static import), only a devDependency in package.json.'],
      ['D-1', 'error', 'src/b.ts', 'Imports package vitest (type-only import), only a devDependency in package.json.'],
    ]);
    assert.ok(results.some((x: string[]) => x[0] === 'D-2' && x[1] === 'none' && /No file matching pkg\/\*\* imports a package declared only as a devDependency/.test(x[3])), JSON.stringify(results));
    assert.ok(results.some((x: string[]) => x[0] === 'D-3' && x[1] === 'none' && /among 1 read in full/.test(x[3])), JSON.stringify(results));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
