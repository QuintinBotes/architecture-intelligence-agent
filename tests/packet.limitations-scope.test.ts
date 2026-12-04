// Issue #76: run limitations name items (paths, commits, page locators). A packet carries only those about
// items in the requester's authorized view, so a restricted item's limitations never reach a requester without access.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { fixturePath } from '../src/ingest.ts';
import { reviewPacket } from '../src/packet.ts';

const editFile = (p: string, f: (s: string) => string) => writeFileSync(p, f(readFileSync(p, 'utf8')));
/** The checkout fixture with restricted page 99 (space-SRE) holding an unread sentence and an oversize second version. */
function restrictedVariant() {
  const dir = join(mkdtempSync(join(tmpdir(), 'archintel-lim-')), 'fx');
  cpSync(fixturePath('checkout'), dir, { recursive: true });
  editFile(join(dir, 'wiki/pages/99/1.md'), (s) => `${s}The reconciler backlog drains slowly after incidents.\n`);
  writeFileSync(join(dir, 'wiki/pages/99/2.md'), `# Big\n${'x'.repeat(1024 * 1024)}`);
  editFile(join(dir, 'wiki/manifest.json'), (s) => s.replace('"pages/99/1.md", "authoredAt": "2026-11-10T09:00:00Z"}',
    '"pages/99/1.md", "authoredAt": "2026-11-10T09:00:00Z"},\n      {"version": 2, "file": "pages/99/2.md", "authoredAt": "2026-11-11T09:00:00Z"}'));
  return dir;
}
const files = async (r: FixtureRun, who: string) => (await reviewPacket({ ingest: r.ingest, authority: r.authority, principal: r.authority.principal(who) })).files;

let present: FixtureRun, absent: FixtureRun;
before(async () => {
  const dir = restrictedVariant();
  [present, absent] = await Promise.all([ingestFixture(dir), ingestFixture(dir, { omitPages: ['99'] })]);
});
after(async () => { await Promise.all([present, absent].map((r) => r.cleanup())); });

describe('run limitations are scoped to the requester (#76)', () => {
  test('the restricted page produces limitations about itself', () => {
    const texts = present.ingest.limitations.map((l) => l.text).join('\n');
    assert.match(texts, /resolver:wiki-a\/99\/1: 1 sentence in "Findings" was not interpreted/);
    assert.match(texts, /resolver:wiki-a\/99\/2 exceeds 1 MiB and was not read/);
  });

  test('noninterference: the reviewer packet is byte-identical with the restricted page present or absent', async () => {
    assert.deepEqual(await files(present, 'reviewer'), await files(absent, 'reviewer'));
    assert.doesNotMatch((await files(present, 'reviewer'))['limitations.json'], /wiki-a\/99/);
  });

  test('the principal granted the restricted space sees its limitations', async () => {
    const f = await files(present, 'sre');
    for (const name of ['limitations.json', 'proposal.md']) {
      assert.match(f[name], /resolver:wiki-a\/99\/1: 1 sentence in \W*Findings\W* was not interpreted/, name);
      assert.match(f[name], /resolver:wiki-a\/99\/2 exceeds 1 MiB and was not read/, name);
    }
  });
});
