// Feature 004 US3 (T12, FR-006, FR-007): a restored older backup serves nothing until the tombstones
// recorded after it replay from the external log, the purge verifies clean, grants revalidate and the
// T07/T12/T13 gates pass; only then does the fence open. A failed gate leaves it fenced.
import assert from 'node:assert/strict';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { authorizedView } from '../src/authz.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { loadIngest, runRecord, type Ledger } from '../src/ledger/port.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { reviewPacket } from '../src/packet.ts';
import { PolicyBroker } from '../src/policy/broker.ts';
import { purge } from '../src/purge/purge.ts';
import { restore } from '../src/purge/restore.ts';
import { appendTombstones, tombstoneOf } from '../src/ledger/tombstone.ts';
import { PublicError, hid } from '../src/util.ts';
import { deleteItem, LEDGERS, tmp, uniq, type Ledgers } from './purge-helpers.ts';

const ITEM99 = hid('item', 'wiki-a', '99');
const NOW = '2026-12-03T00:00:00Z';
const fenced = (e: unknown) => e instanceof PublicError && e.code === 'UNAVAILABLE';

let run: FixtureRun;
let absent: FixtureRun;
before(async () => { [run, absent] = await Promise.all([ingestFixture(), ingestFixture(undefined, { omitPages: ['99'] })]); });
after(async () => { await run.cleanup(); await absent.cleanup(); });

const packets = (r: FixtureRun, corpus: FixtureRun['produced']['corpus']) => Promise.all(['reviewer', 'sre'].map(async (who) =>
  (await reviewPacket({ ingest: { ...r.produced, corpus }, authority: r.authority, principal: r.authority.principal(who) })).files));

/** T07, T12 and T13 against the fenced copy itself (read directly: the serving path refuses while fenced). */
async function gates(L: Ledger, t: string): Promise<string[]> {
  const c = await L.corpus(t);
  const out: string[] = [];
  if (c.items.some((i) => i.id === ITEM99) || c.revisions.some((r) => r.itemId === ITEM99)) out.push('T12: deleted item present');
  const sre = await authorizedView(c, run.authority.principal('sre'), new PolicyBroker(run.authority), ['retrieve', 'cite', 'export']);
  if (sre.revisions.some((r) => r.itemId === ITEM99)) out.push('T07: deleted item visible');
  if (JSON.stringify(await packets(run, c)) !== JSON.stringify(await packets(absent, absent.produced.corpus))) out.push('T13: output differs from absent');
  return out;
}

test('drill: backup, delete, restore the older file → fenced until replay, then T07/T12/T13 pass and it opens (local)', async () => {
  const dir = tmp();
  const t = 'drill';
  const log = join(dir, 'tombstones.log');
  const backup = join(dir, 'backup.db');
  let L = new LocalLedger(join(dir, 'ledger'));
  await L.write(t, run.produced.corpus, runRecord(run.produced));
  L.db(t).exec(`VACUUM INTO '${backup}'`);
  await deleteItem(L, t, ITEM99, '2026-12-02T00:00:00Z', log);
  assert.deepEqual((await purge(L, t, { now: NOW, log })).failures, []);
  await L.close();

  // Restore the backup taken before the delete.
  for (const f of ['-wal', '-shm']) rmSync(join(dir, 'ledger', `${t}.db${f}`), { force: true });
  copyFileSync(backup, join(dir, 'ledger', `${t}.db`));
  L = new LocalLedger(join(dir, 'ledger'));
  try {
    assert.ok((await L.corpus(t)).items.some((i) => i.id === ITEM99), 'the older copy holds the deleted item');
    await assert.rejects(loadIngest(L, t, undefined, log), fenced, 'serves nothing before replay');
    const r = await restore(L, t, {
      backupId: 'nightly-1', log, now: NOW,
      revalidate: async () => { await assert.rejects(loadIngest(L, t), fenced, 'fenced while replaying'); },
      gates: () => gates(L, t),
    });
    assert.deepEqual([r.state, r.failures, r.report.replayed], ['open', [], 1]);
    assert.deepEqual((await L.state(t, 'restore_fence')).map((f) => [f.backupId, f.state]), [['nightly-1', 'open']]);
    const served = await loadIngest(L, t, undefined, log);
    assert.deepEqual(await packets(run, served.corpus), await packets(absent, absent.produced.corpus));
  } finally { await L.close(); }
});

for (const kind of LEDGERS) {
  describe(`restore fence: ${kind.name}`, { skip: kind.skip }, () => {
    let ls: Ledgers;
    before(async () => { ls = await kind.open(); });
    after(() => ls.close());

    test('a copy that lacks a logged tombstone is fenced; a failing gate keeps it fenced; replay then opens it', async () => {
      const t = `fence-${uniq()}`;
      const log = join(tmp(), 'tombstones.log');
      await ls.app.write(t, run.produced.corpus, runRecord(run.produced));
      // Deleted after this copy's backup: only the external log knows.
      appendTombstones(log, t, [tombstoneOf(ITEM99, '2026-12-02T00:00:00Z', NOW, 3)]);
      await assert.rejects(loadIngest(ls.app, t, undefined, log), fenced);
      const failed = await restore(ls.purge, t, { backupId: 'b1', log, now: NOW, gates: async () => ['T07: simulated failure'] });
      assert.equal(failed.state, 'replaying');
      await assert.rejects(loadIngest(ls.app, t), fenced, 'still fenced after a failed gate');
      const ok = await restore(ls.purge, t, { backupId: 'b1', log, now: NOW, gates: () => gates(ls.app, t) });
      assert.deepEqual([ok.state, ok.failures], ['open', []]);
      assert.deepEqual((await loadIngest(ls.app, t, undefined, log)).corpus, absent.produced.corpus);
    });
  });
}
