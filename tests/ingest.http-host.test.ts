// rules1/http-contract with the URL host Proofmesh keeps (proofmesh#902): two services serve the
// same route. Without a Compose service named like the host the target stays ambiguous and no
// interaction is inferred; with one, Proofmesh narrows the match and the interaction says so.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fixturePath, ingest, type IngestResult, type Mappings } from '../src/ingest.ts';
import { buildFixtureRepo } from '../src/sources/git.ts';

const mappings: Mappings = {
  approvedBy: 'architect-1', approvedAt: '2026-11-25', apis: [], events: [],
  components: ['checkout', 'settlement', 'legacy'].map((n) => ({ id: `component:${n}`, name: n, aliases: [], paths: [`${n}/`] })),
};
let work: string, atA: IngestResult, atB: IngestResult;
before(() => {
  work = mkdtempSync(join(tmpdir(), 'archintel-host-'));
  const repo = join(work, 'shop');
  const { A, B } = buildFixtureRepo(fixturePath('http-host'), repo);
  const run = (commit: string, pm: string) => ingest({
    git: [{ instance: 'git-host', repo: 'shop', path: repo, commits: [commit] }], wikiExports: [], mappings,
    proofmeshDataDir: join(work, pm), capturedAt: '2026-12-01T00:00:00Z',
  });
  atA = run(A, 'pm-a');
  atB = run(B, 'pm-b');
});
after(() => rmSync(work, { recursive: true, force: true }));

const interacts = (r: IngestResult) => r.corpus.claims.filter((k) => k.predicate === 'interacts');

test('same route, no host mapping: ambiguous, review required, no interaction inferred', () => {
  const match = atA.corpus.claims.find((k) => k.predicate === 'dispatches_to' && k.attrs.origin === 'contract_match');
  assert.equal(match?.attrs.resolution, 'ambiguous');
  assert.equal(match.attrs.host_unmapped, 'true');
  assert.ok(match.limitations.some((l) => /requires review/.test(l)));
  assert.deepEqual(interacts(atA), []);
});

test('a Compose service named like the URL host picks the handler; the interaction cites the narrowing', () => {
  const [k] = interacts(atB);
  assert.deepEqual([k?.subject, k?.object], ['component:checkout', 'component:settlement']);
  assert.ok(k.limitations.includes('Target identified by route contract match, narrowed by the Compose service named like the URL host'));
  assert.ok(!k.limitations.some((l) => /#902/.test(l)), 'no stale gap limitation');
  assert.equal(interacts(atB).length, 1);
});
