// Feature 004 US1 (T07, R7): revocation denies on the next decision, bumps the policy epoch, leaves
// other principals' output unchanged and retires managed outputs computed under the old epoch.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ingestFixture, provenance, writeOutput, type FixtureRun } from '../src/demo.ts';
import { reviewPacket } from '../src/packet.ts';
import { sweepOutputs } from '../src/purge/purge.ts';
import { tmp } from './purge-helpers.ts';

const files = async (r: FixtureRun, who: string, hooks?: { beforeFinalCheck?: () => void }) =>
  (await reviewPacket({ ingest: r.ingest, authority: r.authority, principal: r.authority.principal(who), hooks })).files;
const all = (f: Record<string, string>) => Object.values(f).join('\n');
const SRE_ONLY = /ledger-reconciler|team-finance|incident|page 99|wiki-a\/99/i;

let absent: FixtureRun; // the same sources without the restricted page
before(async () => { absent = await ingestFixture(undefined, { omitPages: ['99'] }); });
after(() => absent.cleanup());

test('revoke before a request: next packet has no content, count or hint from the scope, and the epoch moved', async () => {
  const r = await ingestFixture();
  try {
    assert.match(all(await files(r, 'sre')), SRE_ONLY);
    const epoch = r.authority.epoch;
    r.authority.revokeGroup('sre', 'sre-private');
    assert.equal(r.authority.epoch, epoch + 1);
    // Byte-identical to a world where the page never existed, at the same epoch: no count or hint survives.
    absent.authority.revokeGroup('sre', 'sre-private');
    assert.deepEqual(await files(r, 'sre'), await files(absent, 'sre'));
  } finally { await r.cleanup(); }
});

test('another principal is unaffected by a revocation that is not theirs', async () => {
  const r = await ingestFixture();
  const control = await ingestFixture();
  try {
    r.authority.revokeGroup('sre', 'sre-private');
    control.authority.revokeGroup('guest', 'eng'); // same epoch, unrelated revocation
    assert.deepEqual(await files(r, 'reviewer'), await files(control, 'reviewer'));
  } finally { await r.cleanup(); await control.cleanup(); }
});

test('revoke during a request: output is recomputed from still-authorized inputs only', async () => {
  const r = await ingestFixture();
  try {
    const f = await files(r, 'sre', { beforeFinalCheck: () => r.authority.revokeGroup('sre', 'sre-private') });
    assert.doesNotMatch(all(f), SRE_ONLY);
    const control = await ingestFixture();
    try {
      control.authority.revokeGroup('sre', 'sre-private');
      assert.deepEqual(f, await files(control, 'sre'));
    } finally { await control.cleanup(); }
  } finally { await r.cleanup(); }
});

test('managed outputs computed under an older epoch are retired on revocation; newer ones stay', async () => {
  const r = await ingestFixture();
  try {
    const staging = tmp();
    const write = async (name: string) => {
      const { packet, files: f } = await reviewPacket({ ingest: r.ingest, authority: r.authority, principal: r.authority.principal('sre') });
      writeOutput(join(staging, name), f, provenance(packet));
    };
    await write('before');
    r.authority.revokeGroup('sre', 'sre-private');
    await write('after');
    assert.equal(sweepOutputs(staging, new Set(), r.authority.epoch), 1);
    assert.deepEqual([existsSync(join(staging, 'before')), existsSync(join(staging, 'after'))], [false, true]);
  } finally { await r.cleanup(); }
});
