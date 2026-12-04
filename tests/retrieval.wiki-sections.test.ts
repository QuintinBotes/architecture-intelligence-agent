// #84: every wiki page version is searchable by section (heading plus body), not only by the
// statements md2 reads. Section spans carry no claims, hide HTML comments, and inherit the page's access.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { authorizedView } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { storageToText } from '../src/extract/storage.ts';
import { addWikiVersion, builder, fixturePath } from '../src/ingest.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { queryEvidence } from '../src/retrieval/lexical.ts';

const ctx = { asOf: '2026-12-03T00:00:00Z' };
const ask = async (r: FixtureRun, who: string, query: string) =>
  queryEvidence(await authorizedView(r.ingest.corpus, r.authority.principal(who), new PolicyBroker(r.authority), ['retrieve']), { concern: 'test', query }, ctx);

// A page md2 reads no statement from: no Decision section, requirements as prose, a list and a code block.
const RFC = `---
title: RFC-12 Checkout package layout
---
Preamble names the quillwort workspace.

# RFC-12 Checkout package layout

## Requirements

- The packageManager key pins the package manager.

\`\`\`json
{ "packageManager": "pnpm@9.0.0" }
\`\`\`
<!-- hidden: zanzibarword
also hidden: marmosetword -->

## Notes

Plain prose about rollout.
`;
const RESTRICTED = `# Restricted runbook\n\nThe quokkaword failover lives here.\n`;

let run: FixtureRun, without: FixtureRun;
before(async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'archintel-test-')), 'fx');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  for (const [id, body] of [['70', RFC], ['71', RESTRICTED]]) {
    mkdirSync(join(dir, 'wiki', 'pages', id));
    writeFileSync(join(dir, 'wiki', 'pages', id, '1.md'), body);
  }
  const mf = join(dir, 'wiki', 'manifest.json');
  const m = JSON.parse(readFileSync(mf, 'utf8'));
  m.pages.push({ id: '70', space: 'PAY', parent: 'space-PAY', versions: [{ version: 1, file: 'pages/70/1.md', authoredAt: '2026-11-01T09:00:00Z' }] });
  m.pages.push({ id: '71', space: 'SRE', parent: 'space-SRE', versions: [{ version: 1, file: 'pages/71/1.md', authoredAt: '2026-11-01T09:00:00Z' }] });
  writeFileSync(mf, JSON.stringify(m));
  [run, without] = await Promise.all([ingestFixture(dir), ingestFixture(dir, { omitPages: ['71'] })]);
});
after(async () => { await run.cleanup(); await without.cleanup(); });

const onPage = (r: Awaited<ReturnType<typeof ask>>, page: string) => r.hits.filter((h) => h.locator.startsWith(`resolver:wiki-a/${page}/1#`));

describe('wiki section spans (#84)', () => {
  test('a page with no statements gets one span per heading section plus its preamble, and no claims', () => {
    const c = run.ingest.corpus;
    const rev = c.revisions.find((r) => r.sourceLocator === 'resolver:wiki-a/70/1')!;
    const spans = c.spans.filter((s) => s.revisionId === rev.id);
    const order = [...spans].sort((a, b) => a.selector.lines![0] - b.selector.lines![0]);
    assert.deepEqual(order.map((s) => [s.selector.heading ?? null, s.selector.occurrence ?? null, s.selector.lines]),
      [[null, null, [4, 5]], ['Requirements', 1, [8, 17]], ['Notes', 1, [18, 21]]], 'sections end at the next heading of any level; the heading-only H1 gets none (#90)');
    for (const s of spans) assert.match(s.sourceLocator, /^resolver:wiki-a\/70\/1#L\d+-L\d+$/);
    const ids = new Set(spans.map((s) => s.id));
    assert.ok(!c.claims.some((k) => k.evidence.some((e) => ids.has(e))), 'section spans carry no claims');
  });

  test('found by its title and by a term from its body', async () => {
    assert.ok(onPage(await ask(run, 'reviewer', 'RFC-12 Checkout package layout'), '70').length);
    assert.ok(onPage(await ask(run, 'reviewer', 'layout'), '70').length, 'a title word found in no section text (#90)');
    const body = onPage(await ask(run, 'reviewer', 'pnpm'), '70');
    assert.deepEqual(body.map((h) => h.selector.heading), ['Requirements'], 'one section holds the code block, not its parent too (#90)');
    assert.ok(onPage(await ask(run, 'reviewer', 'quillwort'), '70').length, 'text before the first heading');
  });

  test('a term only inside an HTML comment is never found', async () => {
    for (const who of ['reviewer', 'sre']) for (const q of ['zanzibarword', 'marmosetword', 'disregard']) assert.deepEqual((await ask(run, who, q)).hits, [], `${who} ${q}`);
  });

  test('a restricted page\'s sections are found only by a principal who may see it, and do not change others\' results', async () => {
    assert.ok(onPage(await ask(run, 'sre', 'quokkaword failover'), '71').length);
    assert.deepEqual((await ask(run, 'reviewer', 'quokkaword')).hits, []);
    for (const q of ['runbook failover', 'pnpm settlement', 'restricted settlement checkout']) assert.deepEqual(await ask(run, 'reviewer', q), await ask(without, 'reviewer', q), q);
  });

  test('on a page with statements, sections do not repeat the title and yield to the statements they hold (#90)', async () => {
    // "interaction" is only in page 81 v6's title (and its heading-only H1): only statement spans carry it.
    const title = (await ask(run, 'reviewer', 'interaction')).hits.map((h) => h.locator);
    assert.ok(title.length && title.every((l) => l.startsWith('resolver:wiki-a/81/6#')), title.join());
    assert.deepEqual(title.filter((l) => /#L\d+-L\d+$/.test(l)), [], 'no section span');
    // Page 99's Findings section holds both matched statement lines: the statements are the hits.
    assert.deepEqual((await ask(run, 'sre', 'ledger-reconciler finance')).hits.map((h) => h.selector.lines), [[11, 11], [10, 10]]);
  });

  test('a Confluence storage page gets section spans through the same path', () => {
    const b = builder({ approvedBy: 'x', approvedAt: 'x', components: [], apis: [], events: [] });
    const { text } = storageToText('<h1>Layout</h1><p>The quillwort workspace.</p><!-- zanzibarword --><h2>Notes</h2><p>Plain prose.</p>', 'Layout');
    addWikiVersion(b, 'cf-a', { pageId: '5', parent: 'space-X', version: 3, authoredAt: '2026-11-01T09:00:00Z', bytes: Buffer.from(text), isCurrent: true }, ctx.asOf);
    assert.deepEqual(b.c.spans.map((s) => s.selector.heading).sort(), ['Layout', 'Notes']);
    assert.deepEqual(b.c.claims, []);
    assert.equal(queryEvidence(b.c, { concern: 't', query: 'quillwort' }, ctx).hits[0]?.selector.heading, 'Layout');
    assert.deepEqual(queryEvidence(b.c, { concern: 't', query: 'zanzibarword' }, ctx).hits, []);
  });
});
