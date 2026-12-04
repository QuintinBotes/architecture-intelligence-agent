// Feature 004 (T13, SC-003): a deleted item hidden-but-present, purged, or never ingested gives
// byte-identical packets for every principal, and after purge the ledger equals one that never saw it.
// Managed outputs that cited the item are removed from export staging. A purged superseding ADR removes
// nothing from any requester's view (#50: supersession runs inside the authorized view).
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authorizedView, FixtureAuthority, type AuthorityConfig } from '../src/authz.ts';
import { ingestFixture, provenance, writeOutput, type FixtureRun } from '../src/demo.ts';
import { fixturePath, loadJson } from '../src/ingest.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { runJob, runWorker } from '../src/worker/worker.ts';
import { runRecord } from '../src/ledger/port.ts';
import type { Corpus } from '../src/model.ts';
import { reviewPacket } from '../src/packet.ts';
import { purge } from '../src/purge/purge.ts';
import { hid, stableStringify } from '../src/util.ts';
import { deleteItem, LEDGERS, tmp, uniq, type Ledgers } from './purge-helpers.ts';
import { page, setup } from './worker-helpers.ts';

let run: FixtureRun;
let absent: FixtureRun;
before(async () => { [run, absent] = await Promise.all([ingestFixture(), ingestFixture(undefined, { omitPages: ['99'] })]); });
after(async () => { await run.cleanup(); await absent.cleanup(); });

const packets = (r: FixtureRun, corpus: Corpus) => Promise.all(['reviewer', 'sre'].map(async (who) =>
  (await reviewPacket({ ingest: { ...r.produced, corpus }, authority: r.authority, principal: r.authority.principal(who) })).files));

for (const kind of LEDGERS) {
  describe(`noninterference after purge: ${kind.name}`, { skip: kind.skip }, () => {
    let ls: Ledgers;
    before(async () => { ls = await kind.open(); });
    after(() => ls.close());

    test('hidden present, purged and absent are byte-identical; the purged ledger equals one that never held the item', async () => {
      const t = `t13-${uniq()}`;
      await ls.app.write(t, run.produced.corpus, runRecord(run.produced));
      const expected = await packets(absent, absent.produced.corpus);
      // Managed export staging: the restricted reader's packet cites the page; the other reader's does not.
      const staging = tmp();
      for (const who of ['reviewer', 'sre']) {
        const { packet, files } = await reviewPacket({ ingest: { ...run.produced, corpus: await ls.app.corpus(t) }, authority: run.authority, principal: run.authority.principal(who) });
        writeOutput(join(staging, who), files, provenance(packet));
      }
      await deleteItem(ls.app, t, hid('item', 'wiki-a', '99'), '2026-12-02T00:00:00Z');
      assert.deepEqual(await packets(run, await ls.app.corpus(t)), expected, 'hidden present');
      const report = await purge(ls.purge, t, { now: '2026-12-03T00:00:00Z', staging });
      assert.deepEqual([report.failures, report.outputs, existsSync(join(staging, 'sre')), existsSync(join(staging, 'reviewer'))], [[], 1, false, true]);
      assert.deepEqual(await packets(run, await ls.app.corpus(t)), expected, 'purged');
      assert.deepEqual(await ls.app.corpus(t), absent.produced.corpus);
    });

    test('a purged accepted ADR that superseded a visible target removes nothing from any view (#50)', async () => {
      const authority = new FixtureAuthority(loadJson<AuthorityConfig>(fixturePath('checkout', 'authority.json')));
      const views = async (t: string) => {
        const c = await ls.app.corpus(t);
        return stableStringify(await Promise.all(['reviewer', 'sre'].map((who) => authorizedView(c, authority.principal(who), new PolicyBroker(authority), ['retrieve']))));
      };
      const [control, t] = [`sup0-${uniq()}`, `sup1-${uniq()}`];
      await runWorker({ ...setup().o, ledger: ls.app, tenant: control });
      const { o, fx } = setup();
      const w = { ...o, ledger: ls.app, tenant: t };
      await runWorker(w);
      const at = '2026-12-02T00:00:00Z';
      fx.add('wiki-a', { op: 'upsert', at, ref: page('120', 1, at, 'space-SRE') }, () => Buffer.from(
        '---\ntitle: ADR-12 Settlement by queue\nstatus: accepted\nsupersedes: wiki-a/81\n---\n# ADR-12 Settlement by queue\n\n## Decision\n\nCheckout publishes SettlementRequested.\n'));
      await runJob(w, 'incremental');
      assert.notEqual(await views(t), await views(control), 'the ADR supersedes the target for the requester who sees it');
      fx.add('wiki-a', { op: 'delete', at: '2026-12-02T01:00:00Z', ref: page('120', 1, at, 'space-SRE') });
      await runJob(w, 'incremental');
      assert.equal(await views(t), await views(control), 'deleted, hidden present');
      assert.deepEqual((await purge(ls.purge, t, { now: '2026-12-03T00:00:00Z' })).failures, []);
      assert.equal(await views(t), await views(control), 'purged');
      assert.deepEqual(await ls.app.corpus(t), await ls.app.corpus(control));
    });
  });
}
