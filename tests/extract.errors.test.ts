// #62: a Proofmesh timeout is named as one, and a failure reports its cause, not the first progress line.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { exportCommit } from '../src/extract/proofmesh.ts';

const saved = { pm: process.env.ARCHINTEL_PROOFMESH, t: process.env.ARCHINTEL_PROOFMESH_TIMEOUT_MS };
afterEach(() => {
  for (const [k, v] of [['ARCHINTEL_PROOFMESH', saved.pm], ['ARCHINTEL_PROOFMESH_TIMEOUT_MS', saved.t]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

/** A stub Proofmesh whose `index` runs `onIndex`; init and repo list succeed. */
function stub(onIndex: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-pmstub-'));
  const bin = join(dir, 'proofmesh');
  writeFileSync(bin, `#!/bin/sh\ncase "$3" in\n  init) exit 0;;\n  repo) echo "repo-a";;\n  index) ${onIndex};;\nesac\n`);
  chmodSync(bin, 0o755);
  writeFileSync(join(dir, 'catalog.db'), '');
  process.env.ARCHINTEL_PROOFMESH = bin;
  return dir;
}

test('a command past the configured limit fails as EXTRACTOR_TIMEOUT, naming the limit', () => {
  const dir = stub('sleep 5');
  process.env.ARCHINTEL_PROOFMESH_TIMEOUT_MS = '300';
  assert.throws(() => exportCommit('/nonexistent', 'c0ffee', dir, 'repo-a'), (e: { code: string; message: string }) =>
    e.code === 'EXTRACTOR_TIMEOUT' && /index exceeded 300 ms/.test(e.message) && /ARCHINTEL_PROOFMESH_TIMEOUT_MS/.test(e.message));
});

test('a failure reports its last meaningful stderr line, not a progress line', () => {
  const dir = stub('echo "[3s] discover" >&2; echo "[1.2m] parse" >&2; echo "error: unsupported repository layout" >&2; exit 1');
  assert.throws(() => exportCommit('/nonexistent', 'c0ffee', dir, 'repo-a'), (e: { code: string; message: string }) =>
    e.code === 'EXTRACTOR_FAILED' && e.message === 'Proofmesh index failed: error: unsupported repository layout');
});
