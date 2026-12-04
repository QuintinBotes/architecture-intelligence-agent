// #68: a file whose extractor evidence is dropped (object hash differs from the pinned blob) is partial
// coverage, so the packet does not call its code facts complete. The trigger is proofmesh#984: a file
// checked out with .gitattributes eol=crlf is hashed after conversion.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingest, type IngestResult } from '../src/ingest.ts';
import { git, resolveCommit } from '../src/sources/git.ts';

let work: string, run: IngestResult;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-eol-'));
  const repo = join(work, 'shop');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, '.gitattributes'), 'src/crlf.ts eol=crlf\n');
  writeFileSync(join(repo, 'src', 'crlf.ts'), 'export function a() {\n  return b();\n}\nexport function b() {\n  return 1;\n}\n');
  writeFileSync(join(repo, 'src', 'lf.ts'), 'export function c() {\n  return 2;\n}\n');
  const env = { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@x.test', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@x.test', GIT_AUTHOR_DATE: '2026-11-25T10:00:00Z', GIT_COMMITTER_DATE: '2026-11-25T10:00:00Z' };
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'eol'], env);
  run = ingest({
    git: [{ instance: 'git-eol', repo: 'shop', path: repo, commits: [resolveCommit(repo, 'HEAD')] }], wikiExports: [],
    mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
    proofmeshDataDir: join(work, 'pm'), capturedAt: '2026-12-01T00:00:00Z',
  });
});
after(() => rmSync(work, { recursive: true, force: true }));

test('a file whose extractor evidence was dropped is partial coverage; others are unchanged', () => {
  const dropped = run.limitations.map((l) => l.text).filter((l) => / did not match the pinned blob/.test(l));
  assert.ok(dropped.some((l) => l.includes('src/crlf.ts')), 'still open upstream at the pin (proofmesh#984); replace this trigger once it is fixed');
  const cov = (p: string) => run.corpus.revisions.find((r) => r.title === p)?.coverage;
  assert.equal(cov('src/crlf.ts'), 'partial');
  assert.ok(!dropped.some((l) => l.includes('src/lf.ts')));
  assert.equal(cov('src/lf.ts'), 'supported');
});
