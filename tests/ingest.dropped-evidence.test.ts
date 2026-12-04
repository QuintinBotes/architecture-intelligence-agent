// #68: a file whose extractor evidence is dropped (object hash differs from the pinned blob) is partial
// coverage, so the packet does not call its code facts complete. The mismatch is made on purpose: a wrapper
// runs the pinned Proofmesh, then rewrites one file's evidence hash in the export and re-seals the store digest.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingest, type IngestResult } from '../src/ingest.ts';
import { git, resolveCommit } from '../src/sources/git.ts';

const wrapper = (real: string, target: string) => `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const args = process.argv.slice(2);
try { process.stdout.write(execFileSync(${JSON.stringify(real)}, args, { stdio: ['ignore', 'pipe', 'inherit'] })); }
catch (e) { process.exit(e.status ?? 1); }
const o = args.indexOf('--out');
const sub = args.indexOf('snapshot');
if (sub >= 0 && args[sub + 1] === 'export' && o > 0) {
  const out = args[o + 1], b = readFileSync(out), n1 = b.indexOf(10), n2 = b.indexOf(10, n1 + 1);
  const m = JSON.parse(b.subarray(n1 + 1, n2).toString()), end = n2 + 1 + m.store.bytes, tmp = out + '.db';
  writeFileSync(tmp, b.subarray(n2 + 1, end));
  const db = new DatabaseSync(tmp);
  db.prepare("UPDATE evidence SET object_hash = ? WHERE file_id IN (SELECT id FROM file WHERE path = ?)").run('0'.repeat(64), ${JSON.stringify(target)});
  db.close();
  const store = readFileSync(tmp); rmSync(tmp);
  m.store.bytes = store.length; m.store.sha256 = createHash('sha256').update(store).digest('hex');
  writeFileSync(out, Buffer.concat([b.subarray(0, n1 + 1), Buffer.from(JSON.stringify(m) + '\\n'), store, b.subarray(end)]));
}
`;

let work: string, run: IngestResult;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-drop-'));
  const repo = join(work, 'shop');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'bad.ts'), 'export function a() {\n  return b();\n}\nexport function b() {\n  return 1;\n}\n');
  writeFileSync(join(repo, 'src', 'good.ts'), 'export function c() {\n  return 2;\n}\n');
  const env = { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@x.test', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@x.test', GIT_AUTHOR_DATE: '2026-11-25T10:00:00Z', GIT_COMMITTER_DATE: '2026-11-25T10:00:00Z' };
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'drop'], env);
  const pm = join(work, 'proofmesh.mjs');
  writeFileSync(pm, wrapper(process.env.ARCHINTEL_PROOFMESH ?? 'proofmesh', 'src/bad.ts'));
  chmodSync(pm, 0o755);
  const saved = process.env.ARCHINTEL_PROOFMESH;
  process.env.ARCHINTEL_PROOFMESH = pm;
  try {
    run = ingest({
      git: [{ instance: 'git-drop', repo: 'shop', path: repo, commits: [resolveCommit(repo, 'HEAD')] }], wikiExports: [],
      mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
      proofmeshDataDir: join(work, 'pm'), capturedAt: '2026-12-01T00:00:00Z',
    });
  } finally { if (saved === undefined) delete process.env.ARCHINTEL_PROOFMESH; else process.env.ARCHINTEL_PROOFMESH = saved; }
});
after(() => rmSync(work, { recursive: true, force: true }));

test('a file whose extractor evidence was dropped is partial coverage; others are unchanged', () => {
  const dropped = run.limitations.map((l) => l.text).filter((l) => / did not match the pinned blob/.test(l));
  assert.ok(dropped.some((l) => l.includes('src/bad.ts')));
  const cov = (p: string) => run.corpus.revisions.find((r) => r.title === p)?.coverage;
  assert.equal(cov('src/bad.ts'), 'partial');
  assert.ok(!dropped.some((l) => l.includes('src/good.ts')));
  assert.equal(cov('src/good.ts'), 'supported');
});
