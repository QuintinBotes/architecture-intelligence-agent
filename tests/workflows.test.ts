// Feature 012 (R2–R6, T02–T06): review workflows on the authorized view, template-only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { PublicError, stableStringify } from '../src/util.ts';
import { compareOptions, compareSnapshots, migrationProposal, type CompareRequest } from '../src/workflows/compare.ts';
import { ask, historyAsOf, impactOf, MAX_LIST, resolveCitation, type WorkflowContext } from '../src/workflows/run.ts';
import { c4Views } from '../src/workflows/views.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-wf-'));
const ctx = (r: FixtureRun, who: string, extra: Partial<WorkflowContext> = {}): WorkflowContext =>
  ({ ingest: r.ingest, authority: r.authority, principal: r.authority.principal(who), ...extra });
const code = (c: string) => (e: unknown) => e instanceof PublicError && e.code === c;
const snaps = (r: FixtureRun) => {
  const s = r.ingest.corpus.snapshots;
  return { baselineId: s.find((x) => x.scope === 'git-a/shop')!.id, targetId: s.find((x) => x.label.endsWith('page 81 v7'))!.id, p99: s.find((x) => x.scope === 'wiki-a/99')!.id };
};
const req = (r: FixtureRun, over: Partial<CompareRequest> = {}): CompareRequest =>
  ({ baselineId: snaps(r).baselineId, targetId: snaps(r).targetId, scope: 'component:checkout', mappingVersion: r.ingest.versions.mappings, ...over });
/** Every span handle in a result resolves for the same requester and purpose. */
const resolvesAll = async (c: WorkflowContext, handles: string[]) => {
  assert.ok(handles.length > 0, 'cites something');
  for (const h of handles) assert.equal((await resolveCitation(c, { opaqueHandle: h, purpose: 'cite' })).spanHandle, h);
};
const variant = async (edit: (dir: string) => void) => {
  const dir = join(tmp(), 'fx');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  edit(dir);
  return ingestFixture(dir);
};
const editFile = (p: string, f: (s: string) => string) => writeFileSync(p, f(readFileSync(p, 'utf8')));
const NUMBERS = /[$€£]|\bUSD\b|\d+\s*(?:%|ms\b|s\b|hours?|days?|weeks?|months?|engineers?|FTE)/i;

/**
 * The fixture plus `n` synthetic claims on a checkout source span and `n` copies of wiki page 81
 * (same space, so the same grants), to exceed the ask and history list caps.
 */
const bulk = (r: FixtureRun, n: number): WorkflowContext => {
  const c = r.ingest.corpus;
  const src = c.claims.find((k) => k.kind === 'observed' && k.state === 'current' && k.subject.startsWith('code:checkout/'))!;
  const page = c.items.find((i) => i.instance === 'wiki-a' && i.nativeId === '81')!;
  const rev = c.revisions.find((x) => x.id === page.currentRevision)!;
  const spans = c.spans.filter((s) => s.revisionId === rev.id);
  const claims = c.claims.filter((k) => k.evidence.some((e) => spans.some((s) => s.id === e)) && !k.premises.length);
  const corpus = { ...c, items: [...c.items], revisions: [...c.revisions], spans: [...c.spans], claims: [...c.claims] };
  for (let i = 0; i < n; i++) {
    const t = `-syn${String(i).padStart(3, '0')}`;
    corpus.claims.push({ ...src, id: src.id + t, object: `component:svc${t}` });
    corpus.items.push({ ...page, id: page.id + t, nativeId: `81${t}`, currentRevision: rev.id + t });
    corpus.revisions.push({ ...rev, id: rev.id + t, itemId: page.id + t });
    corpus.spans.push(...spans.map((s) => ({ ...s, id: s.id + t, revisionId: rev.id + t })));
    corpus.claims.push(...claims.map((k) => ({ ...k, id: k.id + t, evidence: k.evidence.map((e) => e + t) })));
  }
  return ctx({ ...r, ingest: { ...r.ingest, corpus } }, 'reviewer');
};

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

describe('ask (T02, R2)', () => {
  test('current-state answer cites spans and separates source, declared intent and unknown deployed behavior', async () => {
    const c = ctx(run, 'reviewer');
    const a = await ask(c, { question: 'What runs checkout in production today?' });
    assert.equal(a.abstained, null);
    const src = a.sourceEvidence.find((s) => s.text.startsWith('checkout interacts settlement'));
    assert.ok(src, 'the static checkout → settlement call is source evidence');
    assert.equal(src.env, 'source-only');
    assert.ok(a.declaredIntent.some((s) => /checkout publishes SettlementRequested/.test(s.text) && s.state === 'target'), 'the ADR is declared intent');
    assert.ok(!a.sourceEvidence.some((s) => s.kind === 'declared'), 'kinds are kept apart');
    assert.ok(!a.declaredIntent.some((s) => s.approval === 'proposed'), 'the superseded v6 draft is history, not current intent');
    assert.equal(a.deployedBehavior.known, false);
    assert.match(a.deployedBehavior.text, /unknown/i);
    for (const s of [...a.sourceEvidence, ...a.declaredIntent]) assert.ok(s.evidence.length, `${s.text} cites evidence`);
    await resolvesAll(c, a.cited);
  });

  test('unanswerable question abstains and says what evidence would answer it', async () => {
    const a = await ask(ctx(run, 'reviewer'), { question: 'What is the database migration rollback plan?' });
    assert.ok(a.abstained);
    assert.ok(a.wouldAnswer.length > 0);
    assert.deepEqual([a.sourceEvidence, a.declaredIntent, a.cited], [[], [], []]);
  });

  test('hidden-only answer: reviewer abstains identically with the hidden page present or absent; sre is answered', async () => {
    const q = { question: 'Who owns ledger-reconciler?' };
    const without = await ingestFixture(undefined, { omitPages: ['99'] });
    try {
      const a = await ask(ctx(run, 'reviewer'), q);
      assert.ok(a.abstained);
      assert.equal(stableStringify(a), stableStringify(await ask(ctx(without, 'reviewer'), q)));
      assert.doesNotMatch(stableStringify(a), /team-finance|ledger-reconciler is/);
    } finally { await without.cleanup(); }
    assert.ok((await ask(ctx(run, 'sre'), q)).declaredIntent.some((s) => s.text === 'ledger-reconciler owned by team-finance'));
  });

  test('caps each statement list at MAX_LIST and reports matched and truncated (#71)', async () => {
    const c = bulk(run, MAX_LIST + 10);
    const a = await ask(c, { question: 'What runs checkout today?' });
    assert.equal(a.sourceEvidence.length, MAX_LIST);
    assert.ok(a.matched.sourceEvidence > MAX_LIST, `matched ${a.matched.sourceEvidence}`);
    assert.equal(a.truncated.sourceEvidence, true);
    assert.equal(a.truncated.declaredIntent, a.matched.declaredIntent > MAX_LIST);
    assert.equal(a.partial, true);
    assert.deepEqual(a.sourceEvidence.map((s) => s.claimId), (await ask(c, { question: 'What runs checkout today?' })).sourceEvidence.map((s) => s.claimId), 'deterministic');
    const shown = new Set([...a.sourceEvidence, ...a.declaredIntent, ...a.deployedBehavior.observations].flatMap((s) => s.evidence));
    assert.deepEqual(a.cited, [...shown].sort(), 'cited covers the returned statements only');
    const small = await ask(ctx(run, 'reviewer'), { question: 'What runs checkout today?' });
    assert.deepEqual(small.truncated, { sourceEvidence: false, declaredIntent: false, observations: false });
    assert.equal(small.matched.sourceEvidence, small.sourceEvidence.length);
  });

  test('revocation between build and output: recomputed without the revoked scope', async () => {
    const r = await ingestFixture();
    try {
      const a = await ask(ctx(r, 'reviewer', { hooks: { beforeFinalCheck: () => r.authority.epoch === 1 && r.authority.revokeScope('wiki-a', 'space-PAY') } }), { question: 'What runs checkout today?' });
      assert.ok(a.sourceEvidence.length, 'still answered from what remains authorized');
      assert.ok(!a.declaredIntent.some((s) => s.state === 'target'));
      assert.doesNotMatch(stableStringify(a), /SettlementRequested|ADR-7/);
    } finally { await r.cleanup(); }
  });
});

describe('resolveCitation (T06, T13)', () => {
  test('visible handle resolves to its pinned span; hidden, nonexistent and wrong-purpose look the same', async () => {
    const hidden = run.ingest.corpus.spans.find((s) => s.revisionId === run.ingest.corpus.snapshots.find((x) => x.scope === 'wiki-a/99')!.revisionIds[0])!.id;
    const c = ctx(run, 'sre');
    const r = await resolveCitation(c, { opaqueHandle: hidden, purpose: 'cite' });
    assert.equal(r.item, '99');
    assert.equal(r.revision, '1');
    assert.match(r.quoteDigest, /^sha256:/);
    const err = async (f: () => unknown) => { try { await f(); } catch (e) { return [(e as PublicError).code, (e as Error).message]; } assert.fail('expected error'); };
    const denied = await err(() => resolveCitation(ctx(run, 'reviewer'), { opaqueHandle: hidden, purpose: 'cite' }));
    assert.deepEqual(await err(() => resolveCitation(ctx(run, 'reviewer'), { opaqueHandle: 'span_0000000000000000', purpose: 'cite' })), denied);
    assert.deepEqual(await err(() => resolveCitation(ctx(run, 'guest'), { opaqueHandle: run.ingest.corpus.spans[0].id, purpose: 'export' })), denied);
    assert.equal(denied[0], 'NOT_FOUND');
  });

  test('an unknown purpose is a bad request, not a missing citation (#108)', async () => {
    await assert.rejects(resolveCitation(ctx(run, 'sre'), { opaqueHandle: run.ingest.corpus.spans[0].id, purpose: 'steal' as never }), code('BAD_REQUEST'));
  });
});

describe('compareSnapshots (T03, R3)', () => {
  test('fixture: candidate change with both sides cited, target not yet due, premises visible', async () => {
    const c = ctx(run, 'reviewer');
    const cmp = await compareSnapshots(c, req(run));
    const row = cmp.rows.find((r) => r.subject === 'checkout → settlement')!;
    assert.equal(row.classification, 'changed');
    assert.ok(row.baseline.claimIds.length && row.target.claimIds.length);
    assert.equal(cmp.deadline.status, 'not-yet-due');
    assert.equal(cmp.deadline.targetDate, '2027-Q1');
    assert.match(row.verdict, /not yet due/);
    const ids = new Set(run.ingest.corpus.claims.map((k) => k.id));
    for (const p of cmp.premiseIds) assert.ok(ids.has(p));
    await resolvesAll(c, cmp.cited);
  });

  test('errors are never coerced: scope mismatch, mapping version, ambiguous scope name, hidden ≡ absent snapshot', async () => {
    const c = ctx(run, 'reviewer');
    await assert.rejects(compareSnapshots(c, req(run, { scope: 'api:settlement-v1' })), code('SCOPE_MISMATCH'));
    const msg = async (f: () => unknown) => { try { await f(); } catch (e) { return (e as Error).message; } };
    assert.equal(await msg(() => compareSnapshots(c, req(run, { scope: 'component:ledger-reconciler' }))), await msg(() => compareSnapshots(c, req(run, { scope: 'component:nope' }))));
    await assert.rejects(compareSnapshots(ctx(run, 'sre'), req(run, { scope: 'component:ledger-reconciler' })), code('SCOPE_MISMATCH'));
    await assert.rejects(compareSnapshots(c, req(run, { mappingVersion: 'someone@2020-01-01' })), code('AMBIGUOUS_MAPPING'));
    await assert.rejects(compareSnapshots(c, req(run, { targetId: snaps(run).p99 })), code('NOT_FOUND'));
    assert.equal(await msg(() => compareSnapshots(c, req(run, { targetId: snaps(run).p99 }))), await msg(() => compareSnapshots(c, req(run, { targetId: 'snap_0000000000000000' }))));
    assert.equal((await compareSnapshots(c, req(run, { scope: 'checkout' }))).scope, 'component:checkout', 'a unique name resolves');
  });

  test('ambiguous alias: one review-required disputed row with both sides, no false omission', async () => {
    const r = await variant((d) => editFile(join(d, 'mappings.json'), (s) => {
      const m = JSON.parse(s);
      m.components.push({ id: 'component:checkout-web', name: 'checkout-web', aliases: ['Checkout'], paths: [] });
      return JSON.stringify(m);
    }));
    try {
      const c = ctx(r, 'reviewer');
      const cmp = await compareSnapshots(c, req(r));
      const disputed = cmp.rows.filter((x) => x.classification === 'disputed');
      assert.equal(disputed.length, 1);
      assert.equal(disputed[0].requiresReview, true);
      assert.ok(disputed[0].baseline.claimIds.length && disputed[0].target.claimIds.length, 'both sides kept');
      assert.ok(!cmp.rows.some((x) => /checkout/i.test(x.subject) && /→ settlement/.test(x.subject) && ['unresolved-omission', 'added-to-target', 'changed'].includes(x.classification)));
      await assert.rejects(compareSnapshots(c, req(r, { scope: 'checkout' })), code('AMBIGUOUS_MAPPING'));
    } finally { await r.cleanup(); }
  });

  test('target that states both styles: disputed, both kept, no silent pick', async () => {
    const r = await variant((d) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s.replace('Target date: 2027-Q1.', 'Checkout calls settlement synchronously.\nTarget date: 2027-Q1.')));
    try {
      const row = (await compareSnapshots(ctx(r, 'reviewer'), req(r))).rows.find((x) => x.subject === 'checkout → settlement')!;
      assert.equal(row.classification, 'disputed');
      assert.equal(row.requiresReview, true);
      assert.equal(row.target.claimIds.length, 2);
    } finally { await r.cleanup(); }
  });

  test('partial target coverage: PARTIAL', async () => {
    const r = await variant((d) => editFile(join(d, 'wiki/pages/81/7.md'), (s) => s.replace('Target date: 2027-Q1.', 'Checkout should perhaps retry on failure.\nTarget date: 2027-Q1.')));
    try { await assert.rejects(compareSnapshots(ctx(r, 'reviewer'), req(r)), code('PARTIAL')); } finally { await r.cleanup(); }
  });
});

describe('impact (T04, R4)', () => {
  test('owners only where declared; inferred clients kept separate; hidden consumer invisible', async () => {
    const rv = await impactOf(ctx(run, 'reviewer'), { entityId: 'api:settlement-v1' });
    assert.deepEqual(rv.supported, []);
    assert.deepEqual(rv.inferredClients.map((p) => p.names), [['Settlement.v1', 'checkout']]);
    assert.deepEqual(rv.owners, []);
    assert.doesNotMatch(stableStringify(rv), /ledger|finance/);
    const c = ctx(run, 'sre');
    const sre = await impactOf(c, { entityId: 'api:settlement-v1' });
    assert.deepEqual(sre.supported.map((p) => p.names), [['Settlement.v1', 'ledger-reconciler']]);
    assert.deepEqual(sre.inferredClients.map((p) => p.names), [['Settlement.v1', 'checkout']]);
    assert.deepEqual(sre.owners.map((o) => [o.name, o.team]), [['ledger-reconciler', 'team-finance']]);
    assert.ok(sre.ownerUnknown.includes('checkout'));
    await resolvesAll(c, sre.cited);
  });
});

describe('options under constraints (T05, R5)', () => {
  const ids = (o: { options: { id: string }[] }) => o.options.map((x) => x.id);
  test('no constraints: all three requested, no preference, no-change plus a credible alternative', async () => {
    const o = await compareOptions(ctx(run, 'reviewer'), { ...req(run), constraints: {} });
    assert.deepEqual(o.missingConstraints, ['lossTolerance', 'latencyBudget', 'teamCapacity']);
    assert.equal(o.preferred, null);
    assert.ok(ids(o).includes('opt-no-change') && ids(o).length >= 2);
    for (const x of o.options) assert.ok(x.assumptions.length && x.validation.length && x.fit === 'unknown');
    assert.ok(o.experiment.length > 0);
  });

  test('two teams with different constraints get different conditional recommendations and no invented numbers', async () => {
    const a = await compareOptions(ctx(run, 'reviewer'), { ...req(run), constraints: { lossTolerance: 'zero', latencyBudget: 'can-wait-for-dependency', teamCapacity: 'cannot-operate-broker' } });
    const b = await compareOptions(ctx(run, 'reviewer'), { ...req(run), constraints: { lossTolerance: 'zero', latencyBudget: 'cannot-wait-for-dependency', teamCapacity: 'can-operate-broker' } });
    assert.equal(a.preferred, 'opt-bounded-sync');
    assert.equal(a.options.find((x) => x.id === 'opt-queue-outbox')!.fit, 'excluded');
    assert.equal(b.preferred, 'opt-queue-outbox');
    assert.equal(b.options.find((x) => x.id === 'opt-no-change')!.fit, 'excluded');
    assert.notEqual(a.recommendation, b.recommendation);
    for (const o of [a, b]) {
      assert.match(o.recommendation, /^Conditional/);
      assert.ok(ids(o).includes('opt-no-change'));
      assert.doesNotMatch(stableStringify(o), NUMBERS);
    }
    const none = await compareOptions(ctx(run, 'reviewer'), { ...req(run), constraints: { lossTolerance: 'bounded', latencyBudget: 'cannot-wait-for-dependency', teamCapacity: 'cannot-operate-broker' } });
    assert.equal(none.preferred, null, 'no option fits: says so instead of picking');
  });
});

describe('history (R3, US3)', () => {
  test('as-of uses only revisions effective then and still authorized', async () => {
    const c = ctx(run, 'reviewer');
    const sep = await historyAsOf(c, { asOf: '2026-09-15T00:00:00Z' });
    assert.deepEqual(sep.revisions.map((r) => `${r.item}@${r.revision}`), ['81@6']);
    assert.ok(sep.declaredIntent.some((s) => /checkout calls settlement/.test(s.text) && s.approval === 'proposed'));
    assert.doesNotMatch(stableStringify(sep), /SettlementRequested/);
    const oct = await historyAsOf(c, { asOf: '2026-10-20T00:00:00Z' });
    assert.deepEqual(oct.revisions.map((r) => `${r.item}@${r.revision}`), ['81@7']);
    await resolvesAll(c, oct.cited);
    const cfg = loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json'));
    const noHistory = new FixtureAuthority({ ...cfg, grants: cfg.grants.map((g) => (g.instance === 'wiki-a' ? { ...g, history: false } : g)) });
    const denied = await historyAsOf({ ingest: run.ingest, authority: noHistory, principal: noHistory.principal('reviewer') }, { asOf: '2026-09-15T00:00:00Z' });
    assert.deepEqual([denied.revisions, denied.declaredIntent], [[], []]);
  });
});

describe('history caps (#71)', () => {
  test('revisions and statements are capped at MAX_LIST with matched and truncated reported', async () => {
    const n = MAX_LIST + 10;
    const h = await historyAsOf(bulk(run, n), { asOf: '2026-10-20T00:00:00Z' });
    assert.equal(h.revisions.length, MAX_LIST);
    assert.deepEqual([h.matched.revisions, h.truncated.revisions], [n + 1, true]);
    assert.deepEqual(h.revisions, [...h.revisions].sort((x, y) => (`${x.instance}|${x.item}` < `${y.instance}|${y.item}` ? -1 : 1)), 'deterministic order kept');
    assert.equal(h.declaredIntent.length, MAX_LIST);
    assert.ok(h.matched.declaredIntent > MAX_LIST);
    assert.equal(h.truncated.declaredIntent, true);
    assert.equal(h.partial, true);
    const small = await historyAsOf(ctx(run, 'reviewer'), { asOf: '2026-10-20T00:00:00Z' });
    assert.deepEqual([small.matched.revisions, small.truncated.revisions, small.partial], [1, false, false]);
  });
});

describe('migration proposal and views (T06, R6)', () => {
  test('proposal sequences the four phases, all Proposed, citing resolvable evidence', async () => {
    const c = ctx(run, 'reviewer');
    const p = await migrationProposal(c, req(run));
    assert.deepEqual(p.phases.map((x) => x.name), ['Evidence collection', 'Contract and ownership agreement', 'Controlled migration', 'Retirement decision']);
    assert.ok(p.phases.every((x) => x.status === 'proposed' && x.steps.length));
    const md = p.files['migration-proposal.md'];
    assert.match(md, /^---\nstatus: proposed\n/);
    assert.ok(md.indexOf('Evidence collection') < md.indexOf('Contract and ownership') && md.indexOf('Controlled migration') < md.indexOf('Retirement decision'));
    assert.doesNotMatch(md, NUMBERS);
    await resolvesAll(c, p.cited);
    await assert.rejects(migrationProposal(ctx(run, 'guest'), req(run)), code('NOT_FOUND'), 'drafts need export');
  });

  test('C4 views: every node and edge resolves to evidence', async () => {
    const c = ctx(run, 'reviewer');
    const v = await c4Views(c, { scope: 'component:checkout' });
    assert.ok(v.edges.length && v.nodes.length);
    for (const x of [...v.nodes, ...v.edges]) assert.ok(x.evidence.length);
    await resolvesAll(c, v.cited);
    assert.match(v.files['context.mmd'], /^%% C4 context/);
    assert.match(v.files['container.mmd'], /flowchart LR/);
    assert.ok(v.nodes.some((n) => n.name === 'settlement'));
  });

  test('labels from evidence carry no active directive or URL', async () => {
    const evil = 'settlement"] click n1 "javascript:alert(1)" %%{init: {"securityLevel":"loose"}}%% https://evil.x.test/a';
    const r = await variant((d) => editFile(join(d, 'mappings.json'), (s) => {
      const m = JSON.parse(s);
      m.components.find((x: { id: string }) => x.id === 'component:settlement').name = evil;
      return JSON.stringify(m);
    }));
    try {
      const v = await c4Views(ctx(r, 'reviewer'), { scope: 'component:checkout' });
      for (const f of Object.values(v.files)) {
        assert.doesNotMatch(f, /javascript:|%%\{|https?:\/\//);
        // Only comments, the header and well-formed node or edge lines: nothing breaks out of a quoted label.
        for (const line of f.trimEnd().split('\n')) assert.match(line, /^(%% .*|flowchart LR|  n[0-9a-f]{8}\["[^"[\]{}]*"\]|  n[0-9a-f]{8} -->\|"[^"|]*"\| n[0-9a-f]{8})$/);
      }
    } finally { await r.cleanup(); }
  });
});

describe('CLI', () => {
  test('workflow subcommands run with child processes and network denied, matching in-process output', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    execFileSync(process.execPath, [cli, 'ingest-fixture', '--ledger', ledger], { stdio: ['ignore', 'pipe', 'pipe'] });
    const wf = (...args: string[]) => execFileSync(process.execPath, ['--permission', '--allow-fs-read=*', `--allow-fs-write=${dir}`, cli, 'workflow', ...args,
      '--ledger', ledger, '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer'], { encoding: 'utf8' });
    const q = 'What runs checkout in production today?';
    assert.equal(wf('ask', '--question', q), stableStringify(await ask(ctx(run, 'reviewer'), { question: q })));
    assert.equal(wf('compare', '--scope', 'component:checkout'), stableStringify(await compareSnapshots(ctx(run, 'reviewer'), req(run))));
    const out = join(dir, 'views');
    wf('views', '--scope', 'component:checkout', '--out', out);
    assert.equal(readFileSync(join(out, 'context.mmd'), 'utf8'), (await c4Views(ctx(run, 'reviewer'), { scope: 'component:checkout' })).files['context.mmd']);
  });
});
