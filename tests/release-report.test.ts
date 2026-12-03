// Feature 017: the release report is generated from test results (FR-001..FR-003, SC-001).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildReport, parseJunit, renderMarkdown, type RequirementsMap, type TestResult } from '../scripts/release-report.ts';

const xml = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="ok &amp; &lt;fine>" time="0.1" classname="test" file="/repo/tests/a.test.ts"/>
	<testcase name="bad" time="0.1" classname="test" file="/repo/tests/a.test.ts" failure="x">
		<failure type="testCodeFailure" message="x">boom &lt;y></failure>
	</testcase>
	<testcase name="later" time="0" classname="test" file="/repo/tests/a.test.ts">
		<skipped type="skipped" message="true"/>
	</testcase>
	<testsuite name="grp (T13)" time="0" tests="1">
		<testcase name="inner" time="0" classname="grp (T13)" file="/repo/tests/b.test.ts"/>
	</testsuite>
</testsuites>`;

test('JUnit: names unescaped, failures, skips and suites read; paths made relative', () => {
  assert.deepEqual(parseJunit(xml, '/repo'), [
    { file: 'tests/a.test.ts', name: 'ok & <fine>', status: 'pass' },
    { file: 'tests/a.test.ts', name: 'bad', status: 'fail' },
    { file: 'tests/a.test.ts', name: 'later', status: 'skip' },
    { file: 'tests/b.test.ts', name: 'grp (T13) > inner', status: 'pass' },
  ]);
});

const pass = (file: string, name = 't'): TestResult => ({ file, name, status: 'pass' });
const map: RequirementsMap = {
  signoffs: [{ name: 'Policy sign-off', owner: 'security', record: null }],
  requirements: [
    { id: 'R1', title: 'import', evidence: [{ file: 'tests/a.test.ts' }], blockers: [] },
    { id: 'R1 GitHub', title: 'connector', ceiling: 'mock-only', why: 'recorded responses only', evidence: [{ file: 'tests/gh.test.ts' }], blockers: [] },
    { id: 'R5', title: 'options', ceiling: 'partial', why: 'no cost figures', evidence: [{ file: 'tests/a.test.ts' }], blockers: [] },
    { id: 'R7', title: 'least privilege', permission: true, evidence: [{ file: 'tests/m1.test.ts', name: '^authorization' }], blockers: [] },
    { id: 'R9', title: 'ops', evidence: [{ file: 'tests/a.test.ts' }], blockers: [{ what: 'named service owner', owner: 'sponsor', link: 'https://example.test/16' }] },
    { id: 'Investment', title: 'adoption', evidence: [], blockers: [{ what: 'paired review', owner: 'sponsor', link: 'https://example.test/m5' }] },
    { id: 'R10', title: 'retrieval', evidence: [], blockers: [] },
    { id: 'R11', title: 'clients', evidence: [{ file: 'tests/a.test.ts' }, { file: 'tests/gone.test.ts' }], blockers: [] },
  ],
};
const build = { Commit: 'abc', Node: 'v24.0.0' };
const green = [pass('tests/a.test.ts'), pass('tests/gh.test.ts'), pass('tests/m1.test.ts', 'authorization > two principals'), pass('tests/m1.test.ts', 'determinism > bytes')];
const status = (r: ReturnType<typeof buildReport>) => Object.fromEntries(r.requirements.map((x) => [x.id, x.status]));

test('all green: only rows without ceiling, blocker or missing evidence pass', () => {
  const r = buildReport(map, green, build);
  assert.deepEqual(status(r), {
    R1: 'passed', 'R1 GitHub': 'partial', R5: 'partial', R7: 'passed', R9: 'partial', Investment: 'blocked', R10: 'not started', R11: 'partial',
  });
  assert.equal(r.release, 'incomplete');
  assert.equal(r.permissionGate, 'passed');
  assert.deepEqual(r.requirements.find((x) => x.id === 'R7')!.evidence[0], { file: 'tests/m1.test.ts', name: '^authorization', passed: 1, failed: 0, skipped: 0 });
  assert.deepEqual(r.requirements.find((x) => x.id === 'R11')!.missing, ['tests/gone.test.ts']);
  assert.deepEqual(r.unmapped, ['tests/m1.test.ts: determinism > bytes']);
});

test('a failing mapped test flips its row to failed and fails the release', () => {
  const r = buildReport(map, [...green, { file: 'tests/a.test.ts', name: 'broke', status: 'fail' }], build);
  for (const id of ['R1', 'R5', 'R9', 'R11']) assert.equal(status(r)[id], 'failed');
  assert.deepEqual(r.requirements.find((x) => x.id === 'R1')!.failures, ['tests/a.test.ts: broke']);
  assert.equal(r.release, 'failed');
  assert.equal(r.permissionGate, 'passed');
});

test('mock-only evidence never passes, even with every test green and no blocker', () => {
  const only = { signoffs: [], requirements: [map.requirements[1]!] };
  const r = buildReport(only, green, build);
  assert.equal(r.requirements[0]!.status, 'partial');
  assert.equal(r.release, 'incomplete');
  assert.match(renderMarkdown(r), /mock-only: recorded responses only/);
});

test('a permission failure fails the release whatever else passes (FR-003)', () => {
  const r = buildReport(map, [...green, { file: 'tests/m1.test.ts', name: 'authorization > revoked', status: 'fail' }], build);
  assert.equal(status(r).R7, 'failed');
  assert.equal(r.permissionGate, 'failed');
  assert.equal(r.release, 'failed');
  assert.match(renderMarkdown(r), /permission gate failed/i);
});

test('an unmapped failing test still fails the release', () => {
  const r = buildReport(map, [...green, { file: 'tests/x.test.ts', name: 'stray', status: 'fail' }], build);
  assert.equal(r.release, 'failed');
});

test('blockers show what, owner and link; sign-offs are not recorded', () => {
  const md = renderMarkdown(buildReport(map, green, build));
  assert.match(md, /\| Investment \| adoption \| \*\*blocked\*\* \|.*paired review \(owner: sponsor, https:\/\/example\.test\/m5\)/);
  assert.match(md, /Policy sign-off \(security\): not recorded/);
  assert.match(md, /Commit \| abc/);
});

test('the same inputs give the same bytes', () => {
  assert.equal(JSON.stringify(buildReport(map, green, build)), JSON.stringify(buildReport(map, [...green].reverse(), build)));
});

// The checked-in map against the repository: every test is evidence for something, every
// requirement row of the traceability matrix is reported, every blocker names an owner (SC-001).
const real = JSON.parse(readFileSync('docs/requirements.json', 'utf8')) as RequirementsMap;

test('map coverage: every test file mapped, every evidence file present, every blocker owned', () => {
  const mapped = new Set(real.requirements.flatMap((r) => r.evidence.map((e) => e.file)));
  const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts')).map((f) => `tests/${f}`);
  assert.deepEqual(files.filter((f) => !mapped.has(f)), [], 'unmapped test files');
  assert.deepEqual([...mapped].filter((f) => !existsSync(f)), [], 'evidence files that do not exist');
  for (const r of real.requirements) {
    for (const b of r.blockers) assert.ok(b.what && b.owner && /^https:\/\//.test(b.link), `${r.id} blocker needs what, owner, link`);
    if (r.ceiling) assert.ok(r.why, `${r.id} ceiling needs why`);
    for (const e of r.evidence) if (e.name) new RegExp(e.name);
  }
  assert.equal(new Set(real.requirements.map((r) => r.id)).size, real.requirements.length, 'duplicate ids');
});

test('map coverage: every requirement row of docs/traceability.md has a report row', () => {
  const matrix = readFileSync('docs/traceability.md', 'utf8').split('## Delivery status')[0]!;
  const ids = [...matrix.matchAll(/^\| (R\d+|\w+)\b/gm)].map((m) => m[1]!).filter((id) => id !== 'Requirement');
  assert.ok(ids.length >= 13);
  const have = new Set(real.requirements.map((r) => r.id));
  assert.deepEqual(ids.filter((id) => !have.has(id)), []);
});
