// Feature 004 (T13, SC-003): a deleted item hidden-but-present, purged, or never ingested gives
// byte-identical packets for every principal, and after purge the ledger equals one that never saw it.
// Managed outputs that cited the item are removed from export staging.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ingestFixture, provenance, writeOutput, type FixtureRun } from '../src/demo.ts';
import { runRecord } from '../src/ledger/port.ts';
import type { Corpus } from '../src/model.ts';
import { reviewPacket } from '../src/packet.ts';
import { purge } from '../src/purge/purge.ts';
import { hid } from '../src/util.ts';
import { deleteItem, LEDGERS, tmp, uniq, type Ledgers } from './purge-helpers.ts';

let run: FixtureRun;
let absent: FixtureRun;
before(async () => { [run, absent] = await Promise.all([ingestFixture(), ingestFixture(undefined, { omitPages: ['99'] })]); });
after(async () => { await run.cleanup(); await absent.cleanup(); });

const packets = (r: FixtureRun, corpus: Corpus) => ['reviewer', 'sre'].map((who) =>
  reviewPacket({ ingest: { ...r.produced, corpus }, authority: r.authority, principal: r.authority.principal(who) }).files);

for (const kind of LEDGERS) {
  describe(`noninterference after purge: ${kind.name}`, { skip: kind.skip }, () => {
    let ls: Ledgers;
    before(async () => { ls = await kind.open(); });
    after(() => ls.close());

    test('hidden present, purged and absent are byte-identical; the purged ledger equals one that never held the item', async () => {
      const t = `t13-${uniq()}`;
      await ls.app.write(t, run.produced.corpus, runRecord(run.produced));
      const expected = packets(absent, absent.produced.corpus);
      // Managed export staging: the restricted reader's packet cites the page; the other reader's does not.
      const staging = tmp();
      for (const who of ['reviewer', 'sre']) {
        const { packet, files } = reviewPacket({ ingest: { ...run.produced, corpus: await ls.app.corpus(t) }, authority: run.authority, principal: run.authority.principal(who) });
        writeOutput(join(staging, who), files, provenance(packet));
      }
      await deleteItem(ls.app, t, hid('item', 'wiki-a', '99'), '2026-12-02T00:00:00Z');
      assert.deepEqual(packets(run, await ls.app.corpus(t)), expected, 'hidden present');
      const report = await purge(ls.purge, t, { now: '2026-12-03T00:00:00Z', staging });
      assert.deepEqual([report.failures, report.outputs, existsSync(join(staging, 'sre')), existsSync(join(staging, 'reviewer'))], [[], 1, false, true]);
      assert.deepEqual(packets(run, await ls.app.corpus(t)), expected, 'purged');
      assert.deepEqual(await ls.app.corpus(t), absent.produced.corpus);
    });
  });
}
