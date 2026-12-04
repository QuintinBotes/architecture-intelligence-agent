// #81: findById answers as Array.prototype.find by id does, from an index rebuilt when the array grows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findById } from '../src/util.ts';

test('first match by id, misses, and an array that grew after the first lookup', () => {
  const a = [{ id: 'x', n: 1 }, { id: 'y', n: 2 }, { id: 'x', n: 3 }];
  assert.equal(findById(a, 'x')?.n, 1);
  assert.equal(findById(a, 'z'), undefined);
  a.push({ id: 'z', n: 4 });
  assert.equal(findById(a, 'z')?.n, 4);
});
