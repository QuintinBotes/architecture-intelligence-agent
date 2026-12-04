// Issue #69: a target decision the requester can read but that formed no target says why;
// a denied or absent target page keeps the generic reason, and the two cannot be told apart.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { reviewPacket } from '../src/packet.ts';
import { stableStringify } from '../src/util.ts';
import { runWorkflow } from '../src/workflows/index.ts';

const GENERIC_PACKET = 'Comparable baseline and target evidence is not available to this requester.';
const GENERIC_SNAPSHOT = 'The requested snapshot is not available to this requester.';
const PROPOSED = 'The target decision is proposed, not accepted; no comparison was made.';

const editFile = (p: string, f: (s: string) => string) => writeFileSync(p, f(readFileSync(p, 'utf8')));
/** A copy of the checkout fixture with the target page (81 v7) edited. */
const variant = (edit: (dir: string) => void) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'archintel-target-')), 'fx');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  edit(dir);
  return dir;
};
const proposed = (d: string) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s.replace('status: accepted', 'status: proposed'));
const packet = (r: FixtureRun, who: string) => reviewPacket({ ingest: r.ingest, authority: r.authority, principal: r.authority.principal(who) });
/** The workflow's result, or its error, as the CLI dispatches it with operator defaults. */
const workflow = async (r: FixtureRun, who: string, sub: string) => {
  try { return await runWorkflow(sub, { scope: 'component:checkout' }, { ingest: r.ingest, authority: r.authority, principal: r.authority.principal(who) }); }
  catch (e) { return { code: (e as { code?: string }).code, message: (e as Error).message }; }
};
const WORKFLOWS = ['compare', 'options', 'migrate'];

let visible: FixtureRun, denied: FixtureRun, absent: FixtureRun;
before(async () => {
  const dir = variant(proposed);
  // The same proposed page, moved where the reviewer has no grant.
  const deniedDir = variant((d) => { proposed(d); editFile(join(d, 'wiki/manifest.json'), (s) => s.replace('"parent": "space-PAY"', '"parent": "space-SRE"')); });
  [visible, denied, absent] = await Promise.all([ingestFixture(dir), ingestFixture(deniedDir), ingestFixture(dir, { omitPages: ['81'] })]);
});
after(async () => { await Promise.all([visible, denied, absent].map((r) => r.cleanup())); });

describe('unaccepted target decision (#69)', () => {
  test('a visible proposed target: the packet and compare, options and migrate say why', async () => {
    const { packet: p, files } = await packet(visible, 'reviewer');
    assert.equal(p.abstained, PROPOSED);
    assert.equal(JSON.parse(files['gaps.json']).abstained, PROPOSED);
    for (const sub of WORKFLOWS) assert.deepEqual(await workflow(visible, 'reviewer', sub), { code: 'NOT_FOUND', message: PROPOSED }, sub);
  });

  test('a target that declares itself superseded says so', async () => {
    const r = await ingestFixture(variant((d) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s.replace('status: accepted', 'status: accepted\nsuperseded-by: ADR-8'))));
    try {
      const why = 'The target decision declares itself superseded; no comparison was made.';
      assert.equal((await packet(r, 'reviewer')).packet.abstained, why);
      assert.deepEqual(await workflow(r, 'reviewer', 'compare'), { code: 'NOT_FOUND', message: why });
    } finally { await r.cleanup(); }
  });

  test('noninterference: a denied target page and an absent one give identical output', async () => {
    assert.equal((await packet(denied, 'sre')).packet.abstained, PROPOSED, 'the denied page is present for a requester with the grant');
    const d = await packet(denied, 'reviewer'), a = await packet(absent, 'reviewer');
    assert.equal(d.packet.abstained, GENERIC_PACKET);
    assert.deepEqual(d.files, a.files);
    for (const sub of WORKFLOWS) {
      assert.deepEqual(await workflow(denied, 'reviewer', sub), { code: 'NOT_FOUND', message: GENERIC_SNAPSHOT }, sub);
      assert.equal(stableStringify(await workflow(denied, 'reviewer', sub)), stableStringify(await workflow(absent, 'reviewer', sub)), sub);
    }
  });
});

// Issue #80: a target page that is no decision record, or a decision stating nothing comparable, says so instead of an empty gap table.
const NOT_DECISION = 'The target page is not a decision record (no Decision section); no comparison was made.';
const EMPTY_TARGET = 'The target states nothing this version can compare; no gaps were derived.';
const notDecision = (d: string) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s.replace('## Decision', '## Context'));
const TABLE = /\| Row \| Class \|/;

describe('target that yields no comparable statement (#80)', () => {
  test('a visible target page with no Decision section: the packet and the workflows say why', async () => {
    const r = await ingestFixture(variant(notDecision));
    try {
      const { packet: p, files } = await packet(r, 'reviewer');
      assert.equal(p.abstained, NOT_DECISION);
      assert.ok(files['proposal.md'].includes(`**Abstained:** ${NOT_DECISION}`));
      assert.doesNotMatch(files['proposal.md'], TABLE);
      for (const sub of WORKFLOWS) assert.deepEqual(await workflow(r, 'reviewer', sub), { code: 'NOT_FOUND', message: NOT_DECISION }, sub);
    } finally { await r.cleanup(); }
  });

  test('an accepted decision with no comparable statement: no empty table, the workflows say the same', async () => {
    const r = await ingestFixture(variant((d) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s
      .replace('In production, checkout publishes SettlementRequested asynchronously.\nSettlement consumes SettlementRequested.\n', 'Checkout is owned by payments.\n'))));
    try {
      const { packet: p, files } = await packet(r, 'reviewer');
      assert.ok(p.target, 'the target formed');
      assert.equal(p.abstained, EMPTY_TARGET);
      assert.deepEqual(p.gaps, []);
      assert.ok(files['proposal.md'].includes(`**Abstained:** ${EMPTY_TARGET}`));
      assert.doesNotMatch(files['proposal.md'], TABLE);
      for (const sub of WORKFLOWS) assert.deepEqual(await workflow(r, 'reviewer', sub), { code: 'SCOPE_MISMATCH', message: EMPTY_TARGET }, sub);
    } finally { await r.cleanup(); }
  });

  test('noninterference: a denied non-decision target page and an absent one give identical output', async () => {
    const d = await ingestFixture(variant((x) => { notDecision(x); editFile(join(x, 'wiki/manifest.json'), (s) => s.replace('"parent": "space-PAY"', '"parent": "space-SRE"')); }));
    try {
      assert.equal((await packet(d, 'sre')).packet.abstained, NOT_DECISION, 'the denied page is present for a requester with the grant');
      const dp = await packet(d, 'reviewer'), ap = await packet(absent, 'reviewer');
      assert.equal(dp.packet.abstained, GENERIC_PACKET);
      assert.deepEqual(dp.files, ap.files);
      for (const sub of WORKFLOWS) {
        assert.deepEqual(await workflow(d, 'reviewer', sub), { code: 'NOT_FOUND', message: GENERIC_SNAPSHOT }, sub);
        assert.equal(stableStringify(await workflow(d, 'reviewer', sub)), stableStringify(await workflow(absent, 'reviewer', sub)), sub);
      }
    } finally { await d.cleanup(); }
  });
});
