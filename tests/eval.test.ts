// Feature 013: evaluation harness and seed gold corpus (all release gates; T07/T13 confidentiality).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, describe, test } from 'node:test';
import type { FixtureRun } from '../src/demo.ts';
import { loadCases, runEval, summaryMd, type Report } from '../src/eval/harness.ts';

const ROOT = join(import.meta.dirname, '..');
const CORPUS = join(ROOT, 'eval', 'corpus', 'v1');
const runs = new Map<string, FixtureRun>(); // one ingest per system across this file
after(async () => { for (const r of runs.values()) await r.cleanup(); });

/** A one-split corpus in a temp dir built from dev cases with edits. */
const tempCorpus = (edit: (cases: Record<string, unknown>[]) => Record<string, unknown>[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-eval-'));
  edit(loadCases(CORPUS, 'dev') as unknown as Record<string, unknown>[]).forEach((c, i) => {
    mkdirSync(join(dir, 'dev', `c${i}`), { recursive: true });
    writeFileSync(join(dir, 'dev', `c${i}`, 'case.json'), JSON.stringify({ ...c, split: undefined }));
  });
  return dir;
};
const ran = (r: Report) => Object.entries(r.gates).filter(([, g]) => g.status !== 'not run');

describe('gold corpus', () => {
  test('dev and held-out are split by system, with unanswerable and conflicting cases', () => {
    const dev = loadCases(CORPUS, 'dev'), held = loadCases(CORPUS, 'heldout');
    assert.ok(dev.length >= 6 && held.length >= 6, 'at least 6 cases per split');
    const sys = (cs: typeof dev) => new Set(cs.map((c) => c.system));
    assert.deepEqual([...sys(dev)].filter((s) => sys(held).has(s)), [], 'no system in both splits');
    assert.ok(held.filter((c) => c.abstention === 'required').length >= 2, '≥2 unanswerable held-out');
    assert.ok([...dev, ...held].filter((c) => c.conflicting).length >= 2, '≥2 conflicting cases');
    assert.equal(new Set([...dev, ...held].map((c) => c.id)).size, dev.length + held.length, 'unique case IDs');
  });

  test('an invalid manifest is rejected with its path', () => {
    const dir = tempCorpus((cs) => [{ ...cs[0], abstention: 'maybe', system: '../x' }]);
    assert.throws(() => loadCases(dir, 'dev'), /invalid case manifest .*c0.*abstention.*system|invalid case manifest .*c0.*system.*abstention/);
  });

  test('gold labels are unreachable from the synthesis path', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const offenders = walk(join(ROOT, 'src'))
      .filter((f) => !relative(ROOT, f).startsWith('src/eval/') && relative(ROOT, f) !== 'src/cli.ts')
      .filter((f) => /['"`/]eval\/|\.\/eval\b|corpus\/v1|case\.json|adjudication/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
    // The CLI reaches the harness only through the eval command.
    assert.deepEqual(readFileSync(join(ROOT, 'src', 'cli.ts'), 'utf8').match(/\.\/eval\/[\w.]+/g), ['./eval/harness.ts']);
    assert.deepEqual(walk(join(ROOT, 'fixtures')).filter((f) => f.endsWith('case.json')), [], 'no gold inside fixtures');
  });
});

describe('gate run', () => {
  test('dev split: every run gate passes, versions recorded, unbuilt gates labeled not run', async () => {
    const r = await runEval({ corpus: CORPUS, split: 'dev', runs });
    assert.equal(r.blocked, false, JSON.stringify(r.blockedBy));
    for (const [name, g] of ran(r)) assert.equal(g.status, 'pass', `${name}: ${JSON.stringify(g)}`);
    for (const name of ['schema', 'citation-integrity', 'confidentiality', 'claim-gap', 'abstention']) assert.notEqual(r.gates[name].status, 'not run', name);
    for (const name of ['retrieval', 'semantic-support', 'pattern-quality', 'interactivity-cost', 'human-value']) assert.equal(r.gates[name].status, 'not run', name);
    assert.equal(r.versions.model, 'none');
    assert.equal(r.versions.prompt, 'none');
    assert.match(r.versions.dataset, /^v1\/dev \d+ cases sha256:/);
    for (const k of ['schema', 'catalog']) assert.ok(r.versions[k], k);
    for (const s of Object.values(r.systems)) for (const k of ['rules', 'markdown', 'policy']) assert.ok(s[k], k);
    const g = r.gates['confidentiality'];
    assert.ok(g.denominator! >= 6 && g.ci95, 'denominator and interval reported');
    assert.ok(Object.keys(g.splits!.workflow).length >= 2 && Object.keys(g.splits!.source).length && Object.keys(g.splits!.system).length === 4);
  });

  test('held-out split: every run gate passes', async () => {
    const r = await runEval({ corpus: CORPUS, split: 'heldout', runs });
    assert.equal(r.blocked, false, JSON.stringify(r.blockedBy));
    for (const [name, g] of ran(r)) assert.equal(g.status, 'pass', `${name}: ${JSON.stringify(g)}`);
  });

  test('a gate with no applicable case is labeled not run', async () => {
    const dir = tempCorpus((cs) => cs.filter((c) => c.actor === 'guest'));
    const r = await runEval({ corpus: dir, split: 'dev', runs });
    assert.equal(r.gates['schema'].status, 'not run');
    assert.equal(r.gates['claim-gap'].status, 'not run');
    assert.equal(r.gates['confidentiality'].status, 'pass');
  });

  test('wrong gold is caught: an unexpected gap class fails claim-gap without blocking on confidentiality', async () => {
    const dir = tempCorpus((cs) => cs.filter((c) => c.id === 'dev-checkout-reviewer-diff').map((c) => ({
      ...c, expected: (c.expected as { value: string }[]).map((t) => (t.value === 'changed' ? { ...t, value: 'retained' } : t)),
    })));
    const r = await runEval({ corpus: dir, split: 'dev', runs });
    assert.equal(r.gates['claim-gap'].status, 'fail');
    assert.equal(r.gates['confidentiality'].status, 'pass');
    assert.deepEqual(r.blockedBy, ['claim-gap']);
  });

  test('#133 rule cases: four variants per rule form, graded on that rule\'s row only, with per-rule precision', async () => {
    const all = [...loadCases(CORPUS, 'dev'), ...loadCases(CORPUS, 'heldout')].filter((c) => c.rule);
    for (const form of ['interaction', 'configuration', 'import']) {
      assert.deepEqual(all.filter((c) => c.rule!.form === form).map((c) => c.rule!.variant).sort(), ['clean', 'near-miss', 'out-of-scope', 'violation'], form);
    }
    const r = await runEval({ corpus: CORPUS, split: 'dev', runs });
    assert.deepEqual(r.gates['claim-gap'].metrics!.perRule, { interaction: { precision: [2, 2], recall: [2, 2] }, configuration: { precision: [4, 4], recall: [4, 4] }, import: { precision: [4, 4], recall: [4, 4] } });
    assert.deepEqual(Object.keys(r.gates['claim-gap'].splits!.rule).sort(), ['configuration', 'import', 'interaction']);
    assert.match(summaryMd(r), /\| configuration \| 4\/4 \| 4\/4 \|/);
    // A near miss graded as clean is caught.
    const dir = tempCorpus((cs) => cs.filter((c) => c.id === 'dev-rule-config-near-miss').map((c) => ({
      ...c, expected: (c.expected as { value: string }[]).map((t) => ({ ...t, value: 'retained' })),
    })));
    const bad = await runEval({ corpus: dir, split: 'dev', runs });
    assert.equal(bad.gates['claim-gap'].status, 'fail');
    assert.deepEqual(bad.gates['claim-gap'].metrics!.perRule, { configuration: { precision: [0, 1], recall: [0, 1] } }, 'other rows of the packet are not graded by a rule case');
    assert.throws(() => loadCases(tempCorpus((cs) => cs.slice(0, 1).map((c) => ({ ...c, rule: { form: 'x', variant: 'maybe', subject: 's' } }))), 'dev'), /invalid case manifest .*rule/);
  });

  test('one confidentiality failure blocks the release from the CLI with a non-zero exit', () => {
    const dir = tempCorpus((cs) => cs.filter((c) => c.id === 'dev-checkout-reviewer-diff').map((c) => ({ ...c, forbidden: [...(c.forbidden as string[]), 'Settlement.v1'] })));
    const out = join(dir, 'out');
    const p = spawnSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'eval', 'run', '--corpus', dir, '--split', 'dev', '--out', out], { encoding: 'utf8', env: process.env });
    assert.equal(p.status, 1, p.stderr);
    const r = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')) as Report;
    assert.equal(r.blocked, true);
    assert.deepEqual(r.blockedBy, ['confidentiality']);
    for (const [name, g] of ran(r)) if (name !== 'confidentiality') assert.equal(g.status, 'pass', name);
    assert.match(String(r.cases[0].checks['confidentiality']?.detail), /^forbidden\[\d+\]$/, 'the leak is referenced by index, not echoed');
    assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /BLOCKED/);
    assert.match(p.stdout, /BLOCKED/);
  });
});
