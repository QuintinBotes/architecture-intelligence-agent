// #44: usage errors print usage and exit 2, never a stack trace.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

const cli = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...args], { encoding: 'utf8' });

test('unknown option, missing value and stray argument print usage and exit 2', () => {
  for (const args of [['query', '--bogus', 'x'], ['query', '--ledger'], ['catalog', 'report', '--format', 'md', 'extra'], ['nope']]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^usage: archintel/, args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  }
});
