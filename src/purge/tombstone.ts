// Deletion tombstones (feature 004): an item handle, a reason class, the source event time, the capture
// time and the policy epoch. Never a title, path, body or principal. Each is written to the ledger and
// to an append-only log file outside the database, so restoring an older backup cannot erase it.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { hid } from '../util.ts';

export interface Tombstone {
  id: string;
  itemId: string; // opaque item handle
  reasonClass: 'deleted'; // an authoritative source delete; 403 and ambiguous 404 only hide and never tombstone
  eventAt: string; // source event time: revisions authored after it are a new life of the item
  capturedAt: string; // when this service learned of the delete
  epoch: number | null;
}

export const tombstoneOf = (itemId: string, eventAt: string, capturedAt: string, epoch: number | null): Tombstone =>
  ({ id: hid('tomb', itemId, eventAt), itemId, reasonClass: 'deleted', eventAt, capturedAt, epoch });

/** Append and fsync before the ledger commit: a crash in between leaves the store fenced, never a forgotten delete. */
export function appendTombstones(path: string, tenant: string, tombs: Tombstone[]) {
  if (!tombs.length) return;
  const fd = openSync(path, 'a', 0o600);
  try {
    writeSync(fd, tombs.map((t) => JSON.stringify({ tenant, ...t }) + '\n').join(''));
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

export function readTombstones(path: string, tenant: string): Tombstone[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((t) => t.tenant === tenant).map(({ tenant: _, ...t }) => t as Tombstone);
}

/** True when a revision authored at `authoredAt` is covered by a tombstone (not a new life after it). */
export const buried = (t: Pick<Tombstone, 'eventAt'> | undefined, authoredAt: string | null) =>
  !!t && (authoredAt === null || Date.parse(authoredAt) <= Date.parse(t.eventAt));
