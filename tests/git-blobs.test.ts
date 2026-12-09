// Issue #181: blobs read through one `git cat-file --batch` process give exactly what one process per blob gives.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { git, listTree, readBlob, readBlobs } from '../src/sources/git.ts';
import { commandLog } from '../src/util.ts';

test('readBlobs: the same bytes as readBlob, in order, null over the size cap; empty and duplicate blobs included', () => {
  const repo = mkdtempSync(join(tmpdir(), 'archintel-blobs-'));
  try {
    git(repo, ['init', '-q']);
    writeFileSync(join(repo, 'empty.txt'), '');
    writeFileSync(join(repo, 'a.txt'), 'same\n');
    writeFileSync(join(repo, 'b.txt'), 'same\n'); // the same blob twice
    writeFileSync(join(repo, 'big.txt'), 'x'.repeat(1024 * 1024 + 1)); // over the cap
    writeFileSync(join(repo, 'bin.dat'), Buffer.from([0, 10, 255, 10, 10]));
    for (let i = 0; i < 40; i++) writeFileSync(join(repo, `m${i}.txt`), `${i}\n`.repeat(30_000 + i));
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@x.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'blobs']);
    const tree = listTree(repo, 'HEAD');
    const batched = readBlobs(repo, tree);
    assert.equal(batched.length, tree.length);
    tree.forEach((e, i) => assert.deepEqual(batched[i], readBlob(repo, e.blob, e.size), e.path));
    assert.equal(batched[tree.findIndex((e) => e.path === 'big.txt')], null);
    assert.equal(batched[tree.findIndex((e) => e.path === 'empty.txt')]!.length, 0);
    assert.throws(() => readBlobs(repo, [{ blob: '0'.repeat(40), size: 1 }]), /expected blob 0{40}/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('readBlobs: one git process per batch, not per blob', () => {
  const repo = mkdtempSync(join(tmpdir(), 'archintel-blobs-'));
  try {
    git(repo, ['init', '-q']);
    for (let i = 0; i < 50; i++) writeFileSync(join(repo, `f${i}.txt`), `${i}\n`);
    git(repo, ['add', '-A']);
    git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@x.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'many']);
    const tree = listTree(repo, 'HEAD'), before = commandLog.length;
    assert.equal(readBlobs(repo, tree).length, 50);
    assert.deepEqual(commandLog.slice(before), ['git cat-file'], 'one process for 50 blobs');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
