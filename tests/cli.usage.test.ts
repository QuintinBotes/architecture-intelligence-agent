// #44: usage errors print usage and exit 2, never a stack trace; #108: after one line naming the problem.
// #106: read and purge steps never create a local ledger.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const cli = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), ...args], { encoding: 'utf8' });
const AUTHORITY = join(import.meta.dirname, '..', 'fixtures', 'checkout', 'authority.json');

test('unknown option, missing value and stray argument print usage and exit 2', () => {
  for (const args of [['query', '--bogus', 'x'], ['query', '--ledger'], ['catalog', 'report', '--format', 'md', 'extra'], ['nope']]) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /^archintel: .+\nusage: archintel/, args.join(' '));
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  }
});

test('usage errors name the missing or conflicting option before the usage text (#108)', () => {
  for (const [args, reason] of [
    [['review', '--ledger', 'L', '--authority', AUTHORITY, '--principal', 'reviewer'], 'missing --out'],
    [['query', '--ledger', 'L', '--authority', AUTHORITY, '--concern', 'x', '--token', 't', '--jwks', 'j', '--principal', 'guest'], '--token and --principal are exclusive'],
    [['mcp', '--ledger', 'L', '--authority', AUTHORITY, '--jwks', 'j'], 'missing --token-file or ARCHINTEL_TOKEN'],
  ] as const) {
    const r = cli(...args);
    assert.equal(r.status, 2, args.join(' '));
    const [first, second] = r.stderr.split('\n');
    assert.equal(first, `archintel: ${reason}`, args.join(' '));
    assert.match(second, /^usage: archintel/);
  }
});

test('read and purge steps refuse a missing local ledger or tenant and create nothing (#106)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-missing-'));
  const nope = join(dir, 'nope');
  const q = cli('query', '--ledger', nope, '--authority', AUTHORITY, '--principal', 'reviewer', '--concern', 'x');
  assert.equal(q.status, 1);
  assert.match(q.stderr, /^archintel: LEDGER_MISSING: /);
  assert.equal(existsSync(nope), false, 'query created no ledger');
  const p = cli('purge', '--ledger', dir, '--tenant', 't9');
  assert.equal(p.status, 1);
  assert.match(p.stderr, /^archintel: LEDGER_MISSING: /);
  assert.deepEqual(readdirSync(dir), [], 'purge created no tenant file');
});
