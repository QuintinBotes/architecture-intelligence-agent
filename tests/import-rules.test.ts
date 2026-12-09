// Issue #126: "<glob> does not import <glob>" rules over the file-to-file imports Proofmesh resolves. A violation
// cites the import; "holds" is concluded only from files whose imports were read in full; rows stay bounded.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { compare, globRegExp } from '../src/analysis.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { fixturePath } from '../src/ingest.ts';
import { scenarioSnapshots } from '../src/packet.ts';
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
  ]);
  const span = run.ingest.corpus.spans.find((s) => s.id === claims('imports').find((k) => k.object === 'path:libs/db/index.ts')!.evidence[0])!;
  assert.deepEqual(span.selector.lines, [1, 1], 'the import line');
  // A package import Proofmesh does not resolve (proofmesh#1285) and Python imports leave the file partial; a manifest is no read.
  assert.deepEqual(Object.fromEntries(claims('imports-read').map((k) => [k.subject, k.object])), {
    'path:apps/admin/src/page.ts': 'read', 'path:apps/api/app.py': 'partial', 'path:apps/report/src/view.ts': 'read', 'path:apps/web/src/main.ts': 'partial',
    'path:libs/db-client/index.ts': 'read', 'path:libs/db/index.ts': 'read', 'path:libs/db/types.ts': 'read', 'path:libs/ui/button.ts': 'read',
  });
});

test('gap rows: a violation per import, one held row, one row for files not read in full, an unmatched glob not comparable', () => {
  const ids = scenarioSnapshots(run.ingest, run.ingest.corpus);
  const rows = compare(run.ingest.corpus, ids.baseline!, ids.target!, run.ingest.scenario.asOf);
  assert.deepEqual(rows.map((r) => [r.classification, r.subject, r.baseline.claimIds.length]), [
    ['changed', 'apps/report/src/view.ts imports libs/db/types.ts', 1],
    ['changed', 'apps/web/src/main.ts imports libs/db/index.ts', 1],
    ['retained', 'apps/admin/** does not import libs/db/**', 1],
    ['retained', 'apps/report/** does not import libs/db/** except type-only imports', 1],
    ['retained', 'libs/** does not import apps/**', 4],
    ['not-comparable', 'apps/api/** does not import libs/db/**: files not read in full', 1],
    ['not-comparable', 'apps/web/** does not import libs/db/**: files not read in full', 1],
    ['not-comparable', 'services/** does not import libs/**', 0],
  ]);
  const v = rows[1];
  assert.equal(v.baseline.text, 'Imports libs/db/index.ts (static import).');
  assert.match(v.verdict, /^Not satisfied in source\. Target date has passed\.$/);
  assert.equal(rows[0].baseline.text, 'Imports libs/db/types.ts (type-only import).', '#151: without the exception, a type-only import breaks the rule');
  assert.match(rows[2].baseline.text, /among 1 read in full/, 'the db-client lookalike is not libs\/db');
});

test('check: the due MUST violation fails the run; partial files keep a rule unverifiable; paths scope the rules files', async () => {
  const r = await check(ctx());
  assert.deepEqual([r.errors, r.warnings, r.passed, r.review], [1, 1, 3, 3], 'IMP-2 is SHOULD: a warning');
  assert.deepEqual(r.rules.map((x) => [x.paths[0], x.status]).sort(), [
    ['apps/admin/**', 'holds'], ['apps/api/**', 'unverifiable'], ['apps/report/**', 'aspirational'], ['apps/report/**', 'holds'], ['apps/web/**', 'aspirational'], ['libs/**', 'holds'], ['services/**', 'unverifiable'],
  ]);
  assert.equal(r.rules.find((x) => x.paths[0] === 'apps/web/**')!.ruleId, 'IMP-1');
  assert.deepEqual(r.rules.find((x) => x.ruleId === 'IMP-1')!.locations, ['apps/web/src/main.ts#L1-L1', 'apps/web/src/main.ts#L1-L4'], 'the violating import, and the file read only in part');
});
