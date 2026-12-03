// Feature 016 US1: the licence allowlist gate (docs/operations.md PR gates).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed, checkLicences } from '../scripts/check-licences.ts';

test('SPDX expressions: OR needs one allowed licence, AND needs all; unknown or missing fails', () => {
  assert.ok(allowed('MIT'));
  assert.ok(allowed('(MIT OR GPL-3.0)'));
  assert.ok(!allowed('MIT AND GPL-3.0'));
  assert.ok(allowed('(Apache-2.0 AND BSD-3-Clause)'));
  assert.ok(!allowed('GPL-3.0-only'));
  assert.ok(!allowed('SEE LICENSE IN LICENSE.md'));
  assert.ok(!allowed(undefined));
});

test('every installed package has an allowlisted licence', () => {
  const { checked, rejected } = checkLicences('node_modules');
  assert.ok(checked > 0);
  assert.deepEqual(rejected, []);
});
