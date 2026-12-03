// Shared setup for the worker tests (feature 003): fixture connector, local ledger, injected clock.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixtureConnector, type Fault } from '../src/connectors/fixture.ts';
import type { ItemRef } from '../src/connectors/port.ts';
import { fixturePath, loadJson, type Mappings } from '../src/ingest.ts';
import type { Ledger } from '../src/ledger/port.ts';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import type { WorkerOptions } from '../src/worker/worker.ts';

export const T = 't1';

/** Injected clock: sleeping advances time instantly and is recorded. */
export function fakeClock() {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const slept: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { slept.push(ms); t += ms; }, slept };
}

export function setup(opts: { fixture?: string; pageSize?: number; faults?: Fault[]; scope?: string } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'archintel-worker-'));
  const fx = FixtureConnector.fromFixture(opts.fixture ?? fixturePath('checkout'), work, { pageSize: opts.pageSize, faults: opts.faults });
  const L = new LocalLedger(join(work, 'ledger'));
  const clock = fakeClock();
  const o: WorkerOptions = {
    ledger: L, tenant: T, connector: fx, scope: opts.scope ?? 'wiki-a', capturedAt: '2026-12-01T00:00:00Z',
    mappings: loadJson<Mappings>(fixturePath('checkout', 'mappings.json')), clock, callTimeoutMs: 20,
  };
  return { fx, L, o, clock, work };
}

/** Everything the worker leaves in the ledger, minus run-count bookkeeping (job attempts). */
export async function snapshot(L: Ledger, t = T) {
  return {
    corpus: await L.corpus(t),
    job: (await L.state(t, 'job')).map(({ attempts: _, ...j }) => j),
    coverage: await L.state(t, 'coverage'),
    quarantine: await L.state(t, 'quarantine'),
  };
}

export const page = (nativeId: string, revision: number, authoredAt: string, parent = 'space-PAY'): ItemRef =>
  ({ instance: 'wiki-a', nativeId, kind: 'page', parent, revision: String(revision), authoredAt });
export const md = (title: string, body: string) => Buffer.from(`---\ntitle: ${title}\nstatus: accepted\n---\n# ${title}\n\n## Decision\n\n${body}\n`);
export const item = async (L: Ledger, nativeId: string) => (await L.corpus(T)).items.find((i) => i.nativeId === nativeId)!;
