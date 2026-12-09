// Issue #124: `archintel check` writes every rule of the run's target against its baseline as SARIF 2.1.0
// and fails only on a due rule the source breaks; a row that cannot be decided is review, never pass.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { extractMarkdown } from '../src/extract/adr.ts';
import { fixturePath } from '../src/ingest.ts';
import { check, facts, renderRules, statusOf } from '../src/workflows/check.ts';

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(async () => { await run.cleanup(); });

const ctx = (asOf?: string) => ({
  ingest: asOf ? { ...run.ingest, scenario: { ...run.ingest.scenario, asOf } } : run.ingest,
  authority: run.authority, principal: run.authority.principal('reviewer'),
});
const results = (s: Record<string, any>) => s.runs[0].results as Record<string, any>[];

test('SARIF 2.1.0: each gap row is a result; a change not yet due is a warning, undecidable rows are review', async () => {
  const r = await check(ctx());
  assert.equal(r.sarif.version, '2.1.0');
  assert.deepEqual(results(r.sarif).map((x) => [x.properties.classification, x.kind, x.level]), [
    ['changed', 'fail', 'warning'], ['unresolved-omission', 'review', 'none'], ['open-question', 'review', 'none'],
  ]);
  assert.deepEqual([r.errors, r.warnings, r.review, r.passed], [0, 1, 2, 0]);
  const change = results(r.sarif)[0];
  assert.deepEqual(change.locations[0].physicalLocation, { artifactLocation: { uri: 'checkout/pay.py' }, region: { startLine: 10, endLine: 14 } }, 'the source line, through the inferred claim\'s premises');
  assert.match(change.relatedLocations[0].physicalLocation.artifactLocation.uri, /^resolver:wiki-a\//, 'the decision record that states the rule');
  const ruleIds = new Set((r.sarif as Record<string, any>).runs[0].tool.driver.rules.map((x: { id: string }) => x.id));
  assert.deepEqual(results(r.sarif).map((x) => ruleIds.has(x.ruleId)), [true, false, false], 'only a row with a target statement names a rule');
  assert.equal(results(r.sarif)[1].ruleId, undefined);
});

test('once the target date has passed, the same change is an error', async () => {
  const r = await check(ctx('2030-01-01T00:00:00Z'));
  assert.equal(results(r.sarif)[0].level, 'error');
  assert.equal(r.errors, 1);
});

test('CLI: SARIF on stdout, exit 0 without due failures; a missing option is a usage error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-check-'));
  try {
    const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
    assert.equal(cli('ingest-fixture', '--ledger', join(dir, 'ledger')).status, 0);
    const ok = cli('check', '--ledger', join(dir, 'ledger'), '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(results(JSON.parse(ok.stdout)).length, 3);
    assert.match(ok.stderr, /0 failing, 1 not yet due or not MUST, 2 to review, 0 passing, 0 waived/);
    const f = cli('check', '--ledger', join(dir, 'ledger'), '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer', '--format', 'facts');
    assert.deepEqual(JSON.parse(f.stdout).map((x: { status: string }) => x.status), ['fail']);
    assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'reviewer', '--format', 'csv').stderr, /--format must be sarif, facts or rules/);
    assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'reviewer', '--format', 'rules').stderr, /missing --out/);
    const rulesDir = join(dir, '.claude', 'rules', 'archintel');
    assert.equal(cli('check', '--ledger', join(dir, 'ledger'), '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer', '--format', 'rules', '--out', rulesDir).status, 0);
    const md = readdirSync(rulesDir).filter((n) => n.endsWith('.md'));
    assert.equal(md.length, 1);
    assert.match(readFileSync(join(rulesDir, md[0]), 'utf8'), /^---\npaths:/);
    const bad = cli('check', '--ledger', join(dir, 'ledger'), '--principal', 'reviewer');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /missing --authority/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#128: each rule has a baseline status; the checkout rule the source breaks is aspirational, not yet due', async () => {
  const r = await check(ctx());
  assert.deepEqual(r.rules.map((x) => [x.status, x.due, x.rows]), [['aspirational', false, 1]]);
  assert.ok(r.rules[0].evidence.length >= 2, 'the source line and the decision record');
  assert.equal((r.sarif as Record<string, any>).runs[0].tool.driver.rules[0].properties.baselineStatus, 'aspirational');
  assert.equal(statusOf(new Set(['pass'])), 'holds');
  assert.equal(statusOf(new Set(['pass', 'review'])), 'unverifiable', 'one undecided file keeps the rule from holding');
  assert.equal(statusOf(new Set(['review'])), 'unverifiable');
  assert.equal(statusOf(new Set(['pass', 'review', 'fail'])), 'aspirational');
});

test('#130: one scorecard fact per rule; unknown is never pass', async () => {
  const r = await check(ctx());
  assert.deepEqual(facts(r).map((f) => [f.status, f.due, f.baseline === r.baseline, f.asOf]), [['fail', false, true, run.ingest.scenario.asOf]]);
  assert.equal(facts({ ...r, rules: [{ ...r.rules[0], status: 'unverifiable' }] })[0].status, 'unknown');
});

test('#129: a path-scoped Claude Code rules file per rule; a rule with no path is never written global', async () => {
  const r = await check(ctx());
  assert.deepEqual(r.rules.map((x) => [x.paths, x.locations]), [[['checkout/**/*'], ['checkout/pay.py#L10-L14']]]);
  const files = renderRules(r);
  const [[name, text]] = Object.entries(files);
  assert.match(name, /^archintel-[A-Za-z0-9-]+\.md$/);
  assert.match(text, /^---\npaths:\n  - "checkout\/\*\*\/\*"\n---\n/, 'paths frontmatter Claude Code reads');
  assert.match(text, /Aspirational: the baseline source breaks this rule.*not yet due/);
  assert.match(text, /- `checkout\/pay\.py#L10-L14`/);
  assert.deepEqual(renderRules({ ...r, rules: [{ ...r.rules[0], paths: [] }] }), {});
});

test('#127 md2: a rule ID and severity prefix any sentence form; a waiver is one sentence; anything else is counted', () => {
  const md = extractMarkdown(['## Decision', '',
    'Rule SET-1 (MUST): checkout publishes SettlementRequested.',
    'Rule SET-2: settlement consumes SettlementRequested.',
    'Rule SET-3 (SHOULD): checkout is owned by team-checkout.',
    'Waives SET-1 for checkout/** until 2027-06-30, owned by team-checkout: the queue client ships in Q2.',
    'Rule SET-4 (MUST): checkout is fast.', // a body no form reads
    'Rule SET-5 (MUST): Waives SET-1 for x until 2027-01-01, owned by a: b.', // a waiver is not a rule
  ].join('\n'));
  assert.deepEqual(md.statements.map((x) => [x.predicate, x.ruleId, x.severity, x.settings]), [
    ['publishes', 'SET-1', 'must', undefined], ['consumes', 'SET-2', undefined, undefined], ['owned_by', 'SET-3', 'should', undefined],
    ['waives', undefined, undefined, { until: '2027-06-30', owner: 'team-checkout', reason: 'the queue client ships in Q2' }],
  ]);
  assert.deepEqual(md.uninterpreted, { Decision: 2 });
});

test('#127 check: the record\'s rule ID; an accepted waiver suppresses a due failure until its review date, then it fails again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-waiver-'));
  const fx = join(dir, 'checkout');
  cpSync(fixturePath('checkout'), fx, { recursive: true });
  const adr = join(fx, 'wiki', 'pages', '81', '7.md');
  writeFileSync(adr, readFileSync(adr, 'utf8')
    .replace('In production, checkout publishes', 'Rule SET-1 (MUST): In production, checkout publishes')
    .replace('Target date: 2027-Q1.', 'Target date: 2027-Q1.\nWaives SET-1 for checkout/** until 2027-06-30, owned by team-checkout: the queue client ships in Q2.'));
  const w = await ingestFixture(fx);
  try {
    const at = (asOf: string) => check({ ingest: { ...w.ingest, scenario: { ...w.ingest.scenario, asOf } }, authority: w.authority, principal: w.authority.principal('reviewer') });
    const during = await at('2027-05-01T00:00:00Z');
    const change = results(during.sarif)[0];
    assert.equal(change.ruleId, 'SET-1');
    assert.deepEqual([change.level, change.suppressions?.[0]?.status, during.errors, during.waived], ['error', 'accepted', 0, 1]);
    assert.match(change.suppressions[0].justification, /queue client ships in Q2 \(owner team-checkout, review by 2027-06-30\)/);
    assert.deepEqual(during.rules.map((x) => [x.ruleId, x.severity, x.status]), [['SET-1', 'must', 'waived']]);
    assert.equal(facts(during)[0].status, 'waived');
    const expired = await at('2027-08-01T00:00:00Z');
    assert.deepEqual([results(expired.sarif)[0].suppressions, expired.errors, expired.rules[0].status], [undefined, 1, 'aspirational']);
    assert.match(results(expired.sarif)[0].message.text, /^Waiver expired on 2027-06-30\. /);
    const before = await at('2026-12-01T00:00:00Z');
    assert.deepEqual([results(before.sarif)[0].level, before.errors], ['warning', 0], 'not yet due');
  } finally { await w.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test('#147 ratchet: baselineState against a previous run; only a new or changed due failure counts; another scope is refused', async () => {
  const { ratchet } = await import('../src/workflows/check.ts');
  const due = await check(ctx('2030-01-01T00:00:00Z'));
  assert.equal(due.errors, 1);
  const fps = results(due.sarif).map((x) => x.fingerprints['archintel/v2']);
  assert.ok(fps.every((f) => /^sha256:/.test(f)) && new Set(fps).size === fps.length, 'one stable fingerprint per result');
  const same = ratchet(due.sarif, due.sarif);
  assert.deepEqual([same.newErrors, same.counts], [0, { new: 0, unchanged: 3, updated: 0, absent: 0 }], 'a known violation does not fail a ratcheted run');
  const empty = { ...due.sarif, runs: [{ ...(due.sarif as any).runs[0], results: [] }] };
  assert.deepEqual([ratchet(due.sarif, empty).newErrors, ratchet(due.sarif, empty).counts.new], [1, 3], 'a violation the previous run did not have is new');
  const notYetDue = await check(ctx());
  const moved = ratchet(due.sarif, notYetDue.sarif);
  assert.deepEqual([moved.newErrors, moved.counts.updated], [1, 1], 'a warning that became an error is changed and counts');
  const fixed = ratchet(notYetDue.sarif, { ...due.sarif, runs: [{ ...(due.sarif as any).runs[0], results: [...results(due.sarif), { ...results(due.sarif)[0], fingerprints: { 'archintel/v2': 'sha256:gone' } }] }] });
  assert.equal(fixed.counts.absent, 1);
  assert.equal(results(fixed.sarif).at(-1)!.baselineState, 'absent', 'a fixed violation is listed as absent');
  const other = { ...due.sarif, runs: [{ ...(due.sarif as any).runs[0], properties: { ...(due.sarif as any).runs[0].properties, baselineScope: 'git-z/elsewhere' } }] };
  assert.throws(() => ratchet(due.sarif, other), /baseline SARIF is from another source \(git-z\/elsewhere\)/);
  assert.throws(() => ratchet(due.sarif, {}), /not an archintel check run/);
  // #178: results are grouped per importing file since v2, so a v1 baseline is refused, not read as all new.
  const v1 = { ...due.sarif, runs: [{ ...(due.sarif as any).runs[0], results: results(due.sarif).map((x) => ({ ...x, fingerprints: { 'archintel/v1': x.fingerprints['archintel/v2'] } })) }] };
  assert.throws(() => ratchet(due.sarif, v1), /no archintel\/v2 fingerprints: an older archintel wrote it/);
  assert.equal(ratchet(due.sarif, empty).counts.new, 3, 'an empty baseline is no older version');
});

test('#147 CLI: --fail-on new needs --baseline-sarif; a run against itself reports nothing new', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-ratchet-'));
  try {
    const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...a], { encoding: 'utf8' });
    assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'reviewer', '--fail-on', 'new').stderr, /--fail-on new needs --baseline-sarif/);
    assert.match(cli('check', '--ledger', 'L', '--authority', 'A', '--principal', 'reviewer', '--fail-on', 'some').stderr, /--fail-on must be new or all/);
    assert.equal(cli('ingest-fixture', '--ledger', join(dir, 'ledger')).status, 0);
    const base = ['check', '--ledger', join(dir, 'ledger'), '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer'];
    assert.equal(cli(...base, '--out', join(dir, 'prev.sarif')).status, 0);
    const r = cli(...base, '--baseline-sarif', join(dir, 'prev.sarif'), '--fail-on', 'new');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /against the baseline run, 0 new, 0 changed, 3 unchanged, 0 no longer reported; 0 new failing/);
    assert.ok(results(JSON.parse(r.stdout)).every((x) => x.baselineState === 'unchanged'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('#150: a waiver that matches no failing result, or names no rule, is a review result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-stale-'));
  const fx = join(dir, 'checkout');
  cpSync(fixturePath('checkout'), fx, { recursive: true });
  const adr = join(fx, 'wiki', 'pages', '81', '7.md');
  writeFileSync(adr, readFileSync(adr, 'utf8')
    .replace('In production, checkout publishes', 'Rule SET-1 (MUST): In production, checkout publishes')
    .replace('Target date: 2027-Q1.', ['Target date: 2027-Q1.',
      'Waives SET-1 for checkout/** until 2027-06-30, owned by team-checkout: the queue client ships in Q2.',
      'Waives SET-1 for settlement/** until 2027-06-30, owned by team-checkout: wrong path.',
      'Waives SET-9 for checkout/** until 2027-06-30, owned by team-checkout: wrong rule.'].join('\n')));
  const w = await ingestFixture(fx);
  try {
    const r = await check({ ingest: { ...w.ingest, scenario: { ...w.ingest.scenario, asOf: '2027-05-01T00:00:00Z' } }, authority: w.authority, principal: w.authority.principal('reviewer') });
    const stale = results(r.sarif).filter((x) => x.properties.classification === 'stale-waiver');
    assert.deepEqual(stale.map((x) => [x.kind, x.level, x.message.text]).sort(), [
      ['review', 'none', 'Waiver names rule SET-9, which no decision record states; remove it, or fix its rule ID.'],
      ['review', 'none', 'Waiver of SET-1 for settlement/** matches no failing result; remove it, or fix its path.'],
    ]);
    assert.match(stale[0].locations[0].physicalLocation.artifactLocation.uri, /^resolver:wiki-a\//, 'cites the waiver sentence');
    assert.deepEqual([r.waived, r.errors, r.review], [1, 0, 4], 'the matching waiver still applies');
  } finally { await w.cleanup(); rmSync(dir, { recursive: true, force: true }); }
});

test('#153: the decision record\'s Consequences section is the rule\'s help and its rules file says why', async () => {
  const r = await check(ctx());
  const rule = (r.sarif as Record<string, any>).runs[0].tool.driver.rules[0];
  assert.equal(rule.help.text, 'Checkout no longer waits for settlement. Duplicate delivery must be handled by settlement.');
  assert.doesNotMatch(rule.help.text, /disregard/i, 'an HTML comment in the record is not text');
  assert.ok(run.ingest.corpus.spans.some((s) => s.id === rule.properties.helpSpan), 'cited by its section span');
  assert.match(Object.values(renderRules(r))[0], /\nWhy, from the decision record: Checkout no longer waits for settlement\./);
  assert.equal(r.rules[0].why?.spanHandle, rule.properties.helpSpan);
});
