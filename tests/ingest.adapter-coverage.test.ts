// #64: a C# file read at the syntax tier because the C# adapter is not built carries the
// adapter_unavailable coverage reason into the run's limitations, so a reviewer sees its code facts
// are shallow. With the adapter built (PROOFMESH_ADAPTERS=csharp) the same file has no such reason.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingest, type IngestResult } from '../src/ingest.ts';
import { git, resolveCommit } from '../src/sources/git.ts';

let work: string, run: IngestResult;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-cs-'));
  const repo = join(work, 'billing');
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'Billing.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>\n');
  writeFileSync(join(repo, 'src', 'Invoice.cs'), 'namespace Billing;\n\npublic class Invoice\n{\n    public decimal Total() => Tax.Rate * 2m;\n}\n\npublic static class Tax\n{\n    public const decimal Rate = 0.2m;\n}\n');
  const env = { GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@x.test', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@x.test', GIT_AUTHOR_DATE: '2026-11-25T10:00:00Z', GIT_COMMITTER_DATE: '2026-11-25T10:00:00Z' };
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '-A']);
  git(repo, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'C#'], env);
  run = ingest({
    git: [{ instance: 'git-cs', repo: 'billing', path: repo, commits: [resolveCommit(repo, 'HEAD')] }], wikiExports: [],
    mappings: { approvedBy: 'architect-1', approvedAt: '2026-11-25', components: [], apis: [], events: [] },
    proofmeshDataDir: join(work, 'pm'), capturedAt: '2026-12-01T00:00:00Z',
  });
});
after(() => rmSync(work, { recursive: true, force: true }));

test('a C# file without its adapter is partial coverage (adapter_unavailable); with it, none', () => {
  const built = /\bcsharp@/.test(run.versions.proofmesh ?? '');
  const lim = run.limitations.map((l) => l.text).filter((l) => l.startsWith('src/Invoice.cs@')).join('\n');
  if (built) assert.doesNotMatch(lim, /adapter_unavailable/);
  else assert.match(lim, /partial coverage \(adapter_unavailable: adapter_unavailable:csharp\)/);
  const rev = run.corpus.revisions.find((r) => r.title === 'src/Invoice.cs');
  assert.equal(rev?.coverage, built ? 'supported' : 'partial');
});
