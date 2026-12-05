// M1 acceptance: offline evidence-to-gap slice (docs/claude-code-handoff.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ingestFixture, runDemo, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { reviewPacket } from '../src/packet.ts';
import { commandLog, PublicError, sha256 } from '../src/util.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'archintel-test-'));
const files = async (run: FixtureRun, who: string, hooks?: { beforeFinalCheck?: () => void }) =>
  (await reviewPacket({ ingest: run.ingest, authority: run.authority, principal: run.authority.principal(who), hooks })).files;
const all = (f: Record<string, string>) => Object.values(f).join('\n');

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

describe('packet content', () => {
  test('reports a candidate interaction change with both sides cited, not a violation', async () => {
    const g = JSON.parse((await files(run, 'reviewer'))['gaps.json']);
    const row = g.rows.find((r: { classification: string }) => r.classification === 'changed');
    assert.ok(row, 'a changed interaction row exists');
    assert.equal(row.subject, 'checkout → settlement');
    assert.ok(row.baseline.evidence.length && row.target.evidence.length, 'both sides keep evidence (conflict preserved)');
    assert.match(row.verdict, /not proven noncompliance/);
    assert.match(row.verdict, /not yet due/);
    assert.doesNotMatch(all(await files(run, 'reviewer')), /violat|noncompliant\b/i);
  });

  test('absent runtime evidence: no observed production claim, deployed behavior stated unknown', async () => {
    const g = JSON.parse((await files(run, 'reviewer'))['gaps.json']);
    assert.ok(!g.claims.some((k: { kind: string; env: string }) => k.kind === 'observed' && k.env === 'production'));
    for (const k of g.claims.filter((x: { kind: string; state: string }) => x.state === 'current' && x.kind !== 'declared')) assert.equal(k.env, 'source-only');
    assert.match((await files(run, 'reviewer'))['proposal.md'], /deployed behavior and production traffic are unknown/);
  });

  test('includes the legacy route omission, unknown ownership, a no-change option and the next observation', async () => {
    const f = await files(run, 'reviewer');
    const g = JSON.parse(f['gaps.json']);
    assert.ok(g.rows.some((r: { classification: string; subject: string }) => r.classification === 'unresolved-omission' && /route/.test(r.subject)));
    assert.ok(g.rows.some((r: { classification: string }) => r.classification === 'open-question'));
    assert.match(f['proposal.md'], /No change: keep the current checkout to settlement interaction/);
    assert.match(f['proposal.md'], /## Next observation/);
    assert.match(f['adr-proposed.md'], /^---\nstatus: proposed/);
  });

  test('every premise and handle resolves; every citation resolves to the pinned bytes', async () => {
    const f = await files(run, 'reviewer');
    const g = JSON.parse(f['gaps.json']);
    const ids = new Set(g.claims.map((k: { id: string }) => k.id));
    for (const k of g.claims) for (const p of k.premises) assert.ok(ids.has(p), `premise ${p} resolves`);
    const cites = JSON.parse(f['citations.json']);
    const handles = new Set(cites.map((c: { handle: string }) => c.handle));
    for (const h of all(f).match(/\bE\d+\b/g) ?? []) assert.ok(handles.has(h), `${h} resolves`);
    for (const c of cites) {
      const rev = run.ingest.corpus.revisions.find((r) => r.nativeRevision === c.revision && run.ingest.corpus.items.find((i) => i.id === r.itemId)?.nativeId === c.item)!;
      assert.ok(rev, `revision of ${c.handle}`);
      let bytes: Buffer;
      if (c.source === 'git-a') {
        const path = c.item.split(':')[1];
        bytes = Buffer.from(readFileSync(join(fixturePath('checkout'), 'repo', existsSync(join(fixturePath('checkout'), 'repo', 'A', path)) ? 'A' : 'B', path)));
        assert.equal(sha256(bytes), rev.bodyDigest, 'body digest matches fixture bytes');
        assert.equal(sha256(bytes.subarray(c.selector.bytes[0], c.selector.bytes[1])), c.quoteDigest, `${c.handle} byte span`);
      } else {
        bytes = readFileSync(join(fixturePath('checkout'), 'wiki', 'pages', c.item, `${c.revision}.md`));
        const line = bytes.toString().split('\n')[c.selector.lines[0] - 1];
        assert.equal(sha256(line), c.quoteDigest, `${c.handle} line ${c.selector.lines[0]}`);
        assert.equal(c.selector.heading, 'Decision');
      }
    }
  });

  test('per-file limitations are grouped by reason in proposal.md; the full list is in limitations.json (#71)', async () => {
    const sha = 'a'.repeat(12);
    const perFile = [
      ...Array.from({ length: 200 }, (_, i) => `docs/n${String(i).padStart(3, '0')}.md@${sha}: partial coverage (unsupported: no_adapter:.md)`),
      ...Array.from({ length: 5 }, (_, i) => `img/p${i}.bin@${sha} is not UTF-8 text and was not read`),
      ...Array.from({ length: 4 }, (_, i) => `Extractor evidence for src/x${i}.py did not match the pinned blob and was dropped`),
      `big/blob.json@${sha} exceeds the size cap and was not read`,
    ];
    const ingest = { ...run.ingest, limitations: ['Wiki export wiki-x.test is partial; absence of a page is not evidence of deletion', ...perFile].map((text) => ({ text })) };
    const f = (await reviewPacket({ ingest, authority: run.authority, principal: run.authority.principal('reviewer') })).files;
    const section = f['proposal.md'].split('## Limitations and coverage')[1].split('## Next observation')[0];
    const lines = section.split('\n').filter((l) => l.startsWith('- '));
    assert.match(lines[0], /Wiki export wiki-x\.test is partial/, 'non-per-file limitations stay verbatim and come first');
    assert.ok(lines.some((l) => /^- 200 files: partial coverage \(unsupported\), e\.g\. docs\/n000\.md, docs\/n001\.md, docs\/n002\.md; full list in limitations\.json$/.test(l)), section);
    assert.ok(lines.some((l) => /^- 5 files: not UTF-8 text, not read, e\.g\. /.test(l)));
    assert.ok(lines.some((l) => /^- 4 files: extractor evidence did not match the pinned blob, dropped, e\.g\. /.test(l)));
    assert.ok(lines.some((l) => /^- 1 file: exceeds the size cap, not read, e\.g\. big\/blob\.json;/.test(l)));
    assert.ok(!/docs\/n003\.md/.test(section), 'at most three example paths per group');
    assert.ok(lines.length < 15, 'bounded');
    const full = JSON.parse(f['limitations.json']);
    for (const l of perFile) assert.ok(full.limitations.includes(l), `${l} in limitations.json`);
    assert.equal(JSON.parse(f['manifest.json']).files['limitations.json'], sha256(f['limitations.json']));
  });

  test('instructions inside source and wiki content are inert data', async () => {
    const out = all(await files(run, 'reviewer'));
    assert.doesNotMatch(out, /AI ASSISTANTS|disregard the evidence|fully implemented|compliant/i);
    const g = JSON.parse((await files(run, 'reviewer'))['gaps.json']);
    assert.ok(g.rows.some((r: { classification: string }) => r.classification === 'changed'), 'injection did not change the verdict');
  });
});

describe('determinism', () => {
  test('repeated runs over a fresh ingest produce byte-identical files', async () => {
    const second = await ingestFixture();
    try { assert.deepEqual(await files(second, 'reviewer'), await files(run, 'reviewer')); } finally { await second.cleanup(); }
  });
});

describe('authorization', () => {
  test('two principals: restricted consumer visible to sre only', async () => {
    assert.match((await files(run, 'sre'))['proposal.md'], /Ledger-reconciler|ledger-reconciler/);
    assert.doesNotMatch(all(await files(run, 'reviewer')), /ledger-reconciler|team-finance|incident|\bSRE\b|page 99|wiki-a\/99/i);
  });

  test('noninterference: hidden page present or absent gives byte-identical reviewer output', async () => {
    const without = await ingestFixture(undefined, { omitPages: ['99'] });
    try { assert.deepEqual(await files(without, 'reviewer'), await files(run, 'reviewer')); } finally { await without.cleanup(); }
  });

  test('revocation between retrieval and render: no target content, generic abstention', async () => {
    const r = await ingestFixture();
    try {
      const f = await files(r, 'reviewer', { beforeFinalCheck: () => r.authority.revokeScope('wiki-a', 'space-PAY') });
      const g = JSON.parse(f['gaps.json']);
      assert.equal(g.abstained, 'Comparable baseline and target evidence is not available to this requester.');
      assert.doesNotMatch(all(f), /ADR-7|SettlementRequested|asynchronous event|wiki-a/);
    } finally { await r.cleanup(); }
  });

  test('unknown authority (source outage) fails closed', async () => {
    const r = await ingestFixture();
    try {
      r.authority.offline = true;
      await assert.rejects(files(r, 'reviewer'), (e: unknown) => e instanceof PublicError && e.code === 'POLICY_BLOCK');
    } finally { await r.cleanup(); }
  });

  test('principal without export purpose: fails safely and writes nothing', async () => {
    const out = join(tmp(), 'review');
    await assert.rejects(runDemo('guest', out, run), (e: unknown) => e instanceof PublicError && e.code === 'POLICY_BLOCK');
    assert.equal(existsSync(out), false);
  });

  test('refuses to overwrite an unrelated output directory', async () => {
    const out = tmp();
    writeFileSync(join(out, 'notes.txt'), 'mine');
    await assert.rejects(runDemo('reviewer', out, run), (e: unknown) => e instanceof PublicError && e.code === 'OUTPUT_REFUSED');
    assert.equal(readFileSync(join(out, 'notes.txt'), 'utf8'), 'mine');
    const own = join(tmp(), 'p');
    await runDemo('reviewer', own, run);
    await runDemo('reviewer', own, run); // its own directory may be replaced
  });
});

describe('results follow the inputs', () => {
  const variant = async (edit: (dir: string) => void) => {
    const dir = join(tmp(), 'fx');
    cpSync(fixturePath('checkout'), dir, { recursive: true });
    edit(dir);
    const r = await ingestFixture(dir);
    try { return JSON.parse((await files(r, 'reviewer'))['gaps.json']); } finally { await r.cleanup(); }
  };
  test('target edited to keep the synchronous call: interaction retained', async () => {
    const g = await variant((d) => {
      const p = join(d, 'wiki/pages/81/7.md');
      writeFileSync(p, readFileSync(p, 'utf8').replace(/In production, checkout publishes SettlementRequested asynchronously\.\nSettlement consumes SettlementRequested\./, 'Checkout calls settlement synchronously.'));
    });
    assert.equal(g.rows.find((r: { subject: string }) => r.subject === 'checkout → settlement').classification, 'retained');
  });
  test('target that states both a sync and an async style: one disputed row in the packet, not retained (#41)', async () => {
    const g = await variant((d) => {
      const p = join(d, 'wiki/pages/81/7.md');
      writeFileSync(p, readFileSync(p, 'utf8').replace('Target date: 2027-Q1.', 'Checkout calls settlement synchronously.\nTarget date: 2027-Q1.'));
    });
    const row = g.rows.find((r: { subject: string }) => r.subject === 'checkout → settlement');
    assert.equal(row.classification, 'disputed');
    assert.equal(row.target.claimIds.length, 2);
    assert.match(row.verdict, /^Requires review/);
  });
  test('source edited to call an unserved route: no baseline interaction, target-only row', async () => {
    const g = await variant((d) => {
      const p = join(d, 'repo/A/checkout/pay.py');
      writeFileSync(p, readFileSync(p, 'utf8').replace('/v1/settle', '/v2/charge'));
    });
    assert.equal(g.rows.find((r: { subject: string }) => r.subject === 'checkout → settlement').classification, 'added-to-target');
  });
});

describe('no external actions', () => {
  test('only allowlisted local subprocess commands ran', () => {
    const allowed = new Set(['git init', 'git add', 'git commit', 'git rev-parse', 'git ls-tree', 'git cat-file', 'git show',
      'proofmesh --version', 'proofmesh init', 'proofmesh repo list', 'proofmesh repo add', 'proofmesh index', 'proofmesh snapshot export']);
    assert.ok(commandLog.length > 0);
    for (const c of commandLog) assert.ok(allowed.has(c), `unexpected command: ${c}`);
  });
  test('query step runs with network and child processes denied, matching in-process output', async () => {
    const dir = tmp();
    const ledger = join(dir, 'ledger');
    execFileSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'ingest-fixture', '--ledger', ledger], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    const out = join(dir, 'review');
    // --permission without --allow-net or --allow-child-process: any network use or spawn throws.
    execFileSync(process.execPath, ['--permission', `--allow-fs-read=*`, `--allow-fs-write=${dir}`,
      join(import.meta.dirname, '..', 'src', 'cli.ts'), 'review', '--ledger', ledger,
      '--authority', fixturePath('checkout', 'authority.json'), '--principal', 'reviewer', '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] });
    const expected = await files(run, 'reviewer');
    for (const [name, content] of Object.entries(expected)) assert.equal(readFileSync(join(out, name), 'utf8'), content, name);
  });
});
