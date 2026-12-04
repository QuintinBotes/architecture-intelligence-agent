// Feature 010 (R1, R7; T01, T03, T07): governed wiki export audience and reader hardening.
// fixtures/wiki-audience is a two-audience archintel-wiki-export/2 export: space ARC is approved
// for group `arch`, space OPS for group `ops`. Authority grants allow all of `eng`, so the
// audience is what narrows; both must allow.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { authorizedView, FixtureAuthority, lookup, type AuthorityConfig } from '../src/authz.ts';
import { fixturePath, ingest, loadJson, type Mappings, type Scenario } from '../src/ingest.ts';
import { runRecord } from '../src/ledger/port.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { Corpus, Purpose } from '../src/model.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { queryEvidence } from '../src/retrieval/lexical.ts';
import { readWikiExport } from '../src/sources/wiki-export.ts';
import { PublicError } from '../src/util.ts';

const PURPOSES: Purpose[] = ['retrieve', 'cite', 'send-to-approved-model', 'export'];
const all = { subject: '', groups: [] as string[], purposes: PURPOSES };
const cfg: AuthorityConfig = {
  tenant: 't1', issuer: 'https://idp.x.test', audience: 'archintel-review',
  principals: {
    arch: { ...all, subject: 's-arch', groups: ['eng', 'arch'] },
    ops: { ...all, subject: 's-ops', groups: ['eng', 'ops'] },
    outsider: { ...all, subject: 's-out', groups: ['eng'] },
  },
  grants: [{ instance: 'wiki-b', scope: 'space-ARC', groups: ['eng'] }, { instance: 'wiki-b', scope: 'space-OPS', groups: ['eng'] }],
};
const mappings = loadJson<Mappings>(fixturePath('checkout', 'mappings.json'));
const load = (dir = fixturePath('wiki-audience')) =>
  ingest({ git: [], wikiExports: [dir], mappings, proofmeshDataDir: '', capturedAt: '2026-12-03T00:00:00Z' });
const view = async (corpus: Corpus, who: string, purposes = PURPOSES, authority = new FixtureAuthority(cfg)) =>
  await authorizedView(corpus, authority.principal(who), new PolicyBroker(authority), purposes);
const ask = async (corpus: Corpus, who: string, query: string) => queryEvidence(await view(corpus, who, ['retrieve']), { concern: query }, { asOf: '2026-12-03T00:00:00Z' });
const pagesOf = (v: Corpus) => v.items.map((i) => i.nativeId).sort();

/** A writable copy of the audience fixture with its manifest edited. */
function variant(edit: (m: Record<string, any>, dir: string) => void): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'archintel-wiki-')), 'export');
  cpSync(fixturePath('wiki-audience'), dir, { recursive: true });
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  edit(m, dir);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m));
  return dir;
}

describe('governed audience (US1)', () => {
  const { corpus } = load();

  test('SC-001: two-audience export, zero disclosure to non-members for every purpose', async () => {
    for (const p of PURPOSES) {
      assert.deepEqual(pagesOf(await view(corpus, 'arch', [p])), ['201'], p);
      assert.deepEqual(pagesOf(await view(corpus, 'ops', [p])), ['202'], p);
      const out = await view(corpus, 'outsider', [p]);
      assert.equal(out.revisions.length + out.spans.length + out.claims.length + out.entities.length + out.snapshots.length, 0, p);
    }
    const leaks = /pagerbridge|alert\.v1|team-oncall|paging|wiki-b\/202/i;
    for (const q of ['Pagerbridge consumes Alert', 'paging rota', 'team-oncall']) {
      assert.equal((await ask(corpus, 'outsider', q)).hits.length, 0);
      const r = await ask(corpus, 'arch', q);
      assert.doesNotMatch(JSON.stringify(r.hits), leaks);
      assert.equal(r.matched, (await ask(load(variant((m) => { m.pages = m.pages.filter((x: { id: string }) => x.id !== '202'); })).corpus, 'arch', q)).matched, 'hidden present vs absent');
    }
  });

  test('a member cites a page by page, version, heading and digest', async () => {
    const hit = (await ask(corpus, 'arch', 'Archiver owned by team-archive')).hits[0];
    assert.equal(hit.locator, 'resolver:wiki-b/201/2#Findings:1');
    const v = await view(corpus, 'arch');
    const rev = v.revisions.find((r) => r.nativeRevision === '2')!;
    assert.match(rev.bodyDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal((await lookup(corpus, new FixtureAuthority(cfg).principal('arch'), new PolicyBroker(new FixtureAuthority(cfg)), 'wiki-b', '201', 'cite')).id, rev.id);
  });

  test('grant and audience must both allow: revoking the source grant hides a member\'s pages', async () => {
    const authority = new FixtureAuthority(cfg);
    authority.revokeScope('wiki-b', 'space-ARC');
    assert.equal((await view(corpus, 'arch', PURPOSES, authority)).revisions.length, 0);
    const noGrant = new FixtureAuthority({ ...cfg, grants: [] });
    assert.equal((await view(corpus, 'arch', PURPOSES, noGrant)).revisions.length, 0);
  });

  test('an export-level audience covers spaces without their own', async () => {
    const { corpus: c } = load(variant((m) => {
      delete m.spaces.OPS;
      m.audience = { groups: ['ops', 'arch'], approvedBy: 'admin-1@x.test', approvedAt: '2026-11-30T00:00:00Z' };
    }));
    assert.deepEqual(pagesOf(await view(c, 'arch')), ['201', '202']);
    assert.deepEqual(pagesOf(await view(c, 'ops')), ['202']);
    assert.equal((await view(c, 'outsider')).revisions.length, 0);
  });

  test('ungoverned export: ingested but unavailable to everyone for every purpose', async () => {
    const r = load(variant((m) => { delete m.spaces; }));
    assert.equal(r.corpus.revisions.length, 3, 'ingested');
    for (const who of ['arch', 'ops', 'outsider']) for (const p of PURPOSES) assert.equal((await view(r.corpus, who, [p])).revisions.length, 0, `${who} ${p}`);
    assert.ok(r.limitations.some((l) => /without a governed audience/.test(l.text)));
    const partly = load(variant((m) => { delete m.spaces.OPS; }));
    assert.deepEqual(pagesOf(await view(partly.corpus, 'ops')), [], 'a space without an audience stays unavailable');
    assert.deepEqual(pagesOf(await view(partly.corpus, 'arch')), ['201']);
  });

  test('the audience survives the ledger round trip', async () => {
    const r = load();
    const L = new LocalLedger(mkdtempSync(join(tmpdir(), 'archintel-ledger-')));
    try {
      await L.write('t1', r.corpus, runRecord({ ...r, scenario: {} as Scenario, baselineCommit: 'none' }));
      const back = await L.corpus('t1');
      assert.deepEqual(back, r.corpus);
      assert.equal((await view(back, 'outsider')).revisions.length, 0);
      assert.deepEqual(pagesOf(await view(back, 'ops')), ['202']);
    } finally { await L.close(); }
  });

  test('the v1 checkout export still reads, with no audience on its pages', () => {
    const w = readWikiExport(fixturePath('checkout', 'wiki'));
    assert.equal(w.versions.length, 3);
    assert.ok(w.versions.every((v) => v.audience === undefined));
  });
});

describe('reader refusals', () => {
  const refuses = (dir: string, code: string) => assert.throws(() => readWikiExport(dir), (e: unknown) => {
    assert.ok(e instanceof PublicError, String(e));
    assert.equal(e.code, code, e.message);
    assert.doesNotMatch(e.message, /20[12]|pages\/|\.md|ARC|OPS|evil/, 'error names no item');
    return true;
  });

  test('unknown or missing format version', () => {
    refuses(variant((m) => { m.format = 'archintel-wiki-export/3'; }), 'SOURCE_FORMAT');
    refuses(variant((m) => { delete m.format; }), 'SOURCE_FORMAT');
  });
  test('a v1 manifest that declares an audience (it would be ignored, widening access)', () => {
    refuses(variant((m) => { m.format = 'archintel-wiki-export/1'; }), 'SOURCE_FORMAT');
  });
  test('malformed audience', () => {
    refuses(variant((m) => { m.spaces.ARC.audience.groups = []; }), 'SOURCE_FORMAT');
    refuses(variant((m) => { delete m.spaces.OPS.audience.approvedBy; }), 'SOURCE_FORMAT');
    refuses(variant((m) => { m.audience = { groups: ['arch'], approvedBy: 'admin-1@x.test', approvedAt: 'yesterday' }; }), 'SOURCE_FORMAT');
  });
  test('path escape', () => {
    refuses(variant((m) => { m.pages[0].versions[0].file = '../evil.md'; }), 'SOURCE_PATH');
    refuses(variant((m) => { m.pages[0].versions[0].file = '/etc/hosts'; }), 'SOURCE_PATH');
  });
  test('symbolic links: page file, directory on the path, manifest', () => {
    refuses(variant((m, d) => { symlinkSync(join(d, 'pages/201/2.md'), join(d, 'evil.md')); m.pages[0].versions[0].file = 'evil.md'; }), 'SOURCE_PATH');
    refuses(variant((m, d) => { symlinkSync(join(d, 'pages/201'), join(d, 'evil')); m.pages[0].versions[0].file = 'evil/1.md'; }), 'SOURCE_PATH');
    const outer = mkdtempSync(join(tmpdir(), 'archintel-wiki-'));
    const real = variant(() => {});
    cpSync(join(real, 'pages'), join(outer, 'pages'), { recursive: true });
    symlinkSync(join(real, 'manifest.json'), join(outer, 'manifest.json'));
    refuses(outer, 'SOURCE_PATH');
  });
  test('missing file and a directory in place of a file', () => {
    refuses(variant((m) => { m.pages[0].versions[0].file = 'pages/201/9.md'; }), 'SOURCE_PATH');
    refuses(variant((m) => { m.pages[0].versions[0].file = 'pages/201'; }), 'SOURCE_PATH');
  });
  test('duplicate page and duplicate version entries', () => {
    refuses(variant((m) => { m.pages.push(structuredClone(m.pages[1])); }), 'SOURCE_DUPLICATE');
    refuses(variant((m) => { m.pages[0].versions.push({ ...m.pages[0].versions[0], file: 'pages/201/2.md' }); }), 'SOURCE_DUPLICATE');
  });
  test('non-UTF-8 page body', () => {
    refuses(variant((_, d) => { writeFileSync(join(d, 'pages/201/1.md'), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a])); }), 'SOURCE_ENCODING');
  });
});

describe('oversize pages (> 1 MiB): flagged, never truncated', () => {
  test('the oversize version is not read; history stays, current is unavailable', async () => {
    const dir = variant((_, d) => { writeFileSync(join(d, 'pages/201/2.md'), '# Big\n' + 'x'.repeat(1024 * 1024)); });
    const w = readWikiExport(dir);
    assert.equal(w.versions.find((v) => v.pageId === '201' && v.version === 2)!.bytes, null);
    const r = load(dir);
    // Named, so scoped to the page: only requesters who can see page 201 get it (#76).
    assert.deepEqual(r.limitations.filter((l) => /exceeds 1 MiB/.test(l.text)),
      [{ text: 'resolver:wiki-b/201/2 exceeds 1 MiB and was not read', about: r.corpus.items.find((i) => i.nativeId === '201')!.id }]);
    const v = await view(r.corpus, 'arch');
    assert.deepEqual(v.revisions.map((x) => x.nativeRevision), ['1'], 'only the readable historical version');
    const authority = new FixtureAuthority(cfg);
    await assert.rejects(lookup(r.corpus, authority.principal('arch'), new PolicyBroker(authority), 'wiki-b', '201', 'cite'),
      (e: unknown) => e instanceof PublicError && e.code === 'NOT_FOUND');
  });
});
