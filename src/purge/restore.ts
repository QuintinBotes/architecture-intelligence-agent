// Restore fence (feature 004): a restored copy serves nothing (see `loadIngest`) until the deletes
// recorded after its backup replay from the external tombstone log, the purge verifies clean, grants
// revalidate against the source and the negative gates (T07/T12/T13) pass.
// States move fenced → replaying → verified → open; any failure leaves the copy fenced.
import type { Ledger } from '../ledger/port.ts';
import { hid } from '../util.ts';
import { EMPTY, purge, type PurgeReport } from './purge.ts';

export type FenceState = 'fenced' | 'replaying' | 'verified' | 'open';
export interface RestoreOptions {
  backupId: string; log: string; now: string; staging?: string;
  /** Re-check source visibility while fenced, e.g. a reconcile job per scope; each returned string is a failure. */
  revalidate?: () => Promise<string[] | void>;
  /** Negative gates run on the fenced copy; each returned string is a failure. */
  gates?: () => Promise<string[]>;
}

export async function restore(L: Ledger, tenant: string, o: RestoreOptions): Promise<{ state: FenceState; report: PurgeReport; failures: string[] }> {
  const set = (state: FenceState) => L.commit(tenant, EMPTY, { runId: 'restore', heads: [],
    state: [{ table: 'restore_fence', rec: { id: hid('fence', o.backupId), backupId: o.backupId, state, at: o.now } }] });
  await set('fenced');
  await set('replaying');
  const report = await purge(L, tenant, { now: o.now, log: o.log, staging: o.staging });
  const failures = [...report.failures, ...((await o.revalidate?.()) ?? []), ...((await o.gates?.()) ?? [])];
  if (failures.length) return { state: 'replaying', report, failures };
  await set('verified');
  await set('open');
  return { state: 'open', report, failures };
}
