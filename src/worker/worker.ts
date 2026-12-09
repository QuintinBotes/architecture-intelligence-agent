// Ingestion worker (feature 003): drives a connector through backfill, incremental and reconcile
// jobs. Each page commits its rows, lineage, head moves, job state and cursor in one ledger
// transaction, so a crash replays at most one page, and replay is harmless (idempotent rows,
// forward-only heads). Single writer per scope; items in a page are read one at a time.
import { SourceError, type Change, type Connector, type ItemRef } from '../connectors/port.ts';
import { extractMarkdown } from '../extract/adr.ts';
import { addWikiVersion, builder, deriveTargetRules, fileItem, fileRevision, uniqueLimitations, type Limitation, type Mappings } from '../ingest.ts';
import { runRecord, type Head, type Ledger, type PageCommit } from '../ledger/port.ts';
import type { Corpus } from '../model.ts';
import { appendTombstones, buried, tombstoneOf, type Tombstone } from '../ledger/tombstone.ts';
import { canonicalText, hid, PublicError, sha256 } from '../util.ts';
import { systemClock, withRetry, type Clock } from './retry.ts';

export type Phase = 'backfill' | 'incremental' | 'reconcile';
export interface Job {
  id: string; scope: string; phase: Phase; state: 'running' | 'done' | 'failed';
  watermark: string | null; cursor: string | null; attempts: number; reasons: string[];
  /** Scoped limitations of the pages this job read (#76); not stored with the job row. */
  limitations?: Limitation[];
}
export interface WorkerOptions {
  ledger: Ledger; tenant: string; connector: Connector; scope: string; mappings: Mappings;
  capturedAt: string; // pinned capture time for revision rows
  clock?: Clock; seed?: string;
  jobDeadlineMs?: number; callTimeoutMs?: number; overlapMs?: number;
  /** Named step hook ('lease', 'page', 'revoked', 'staged', 'committed'); crash tests exit here. */
  checkpoint?: (name: string) => void;
  /** Append-only tombstone log outside the ledger (feature 004); required wherever backups are restored. */
  tombstoneLog?: string;
  /** Current policy epoch, recorded on tombstones. */
  epoch?: () => number;
}

const REMOVALS = new Set(['revoke', 'delete']);
const empty = (): Corpus => ({ items: [], revisions: [], spans: [], claims: [], entities: [], snapshots: [] });
const itemId = (r: ItemRef) => hid('item', r.instance, r.nativeId);
// Same identities as ingest: wiki versions hash as numbers, commits as strings.
const revId = (r: ItemRef) => hid('rev', r.instance, r.nativeId, r.kind === 'page' ? Number(r.revision) : r.revision);

/** Backfill once, then an incremental pass. */
export async function runWorker(o: WorkerOptions): Promise<Job> {
  const first = await runJob(o, 'backfill');
  const job = await runJob(o, 'incremental');
  return { ...job, limitations: uniqueLimitations([...first.limitations ?? [], ...job.limitations ?? []]) };
}

export async function runJob(o: WorkerOptions, phase: Phase): Promise<Job> {
  const { ledger, tenant, connector, scope } = o;
  const clock = o.clock ?? systemClock;
  const deadline = clock.now() + (o.jobDeadlineMs ?? 15 * 60_000);
  const cp = o.checkpoint ?? (() => {});
  const jobs = await ledger.state(tenant, 'job');
  const load = (p: Phase) => {
    const r = jobs.find((j) => j.id === hid('job', scope, p));
    return r ? ({ ...r, attempts: Number(r.attempts) } as unknown as Job) : undefined;
  };
  const prior = load(phase);
  if (phase === 'backfill' && prior?.state === 'done') return prior;
  const base = load('backfill');
  if (phase !== 'backfill' && base?.state !== 'done') throw new PublicError('WORKER_ORDER', 'Run the backfill for this scope first.');
  // shortcut: reconcile rescans from the start after a crash (no persisted seen-set); shard it when scans exceed quota.
  const resume = phase !== 'reconcile' && prior?.state === 'running' ? prior.cursor : null;
  const job: Job = {
    id: hid('job', scope, phase), scope, phase, state: 'running', watermark: prior?.watermark ?? base?.watermark ?? null,
    cursor: resume, attempts: (prior?.attempts ?? 0) + 1, reasons: resume ? prior!.reasons : [],
  };
  const reason = (r: string) => { if (!job.reasons.includes(r)) job.reasons = [...job.reasons, r].sort(); };
  const jobRow = { table: 'job' as const, get rec() { return { ...job, attempts: String(job.attempts) } as Record<string, unknown>; } };
  const coverageRow = () => ({ table: 'coverage' as const, rec: { id: hid('cov', scope), scope, state: job.reasons.length ? 'partial' : 'complete', reason: job.reasons.join(',') || null } });
  const commit = (c: Corpus, heads: Head[], state: PageCommit['state']) => ledger.commit(tenant, c, { runId: job.id, heads, state });
  // shortcut: limitations of pages read before a crash or deadline are not kept (the job row holds none); stage them per page if that matters.
  const limitations: Limitation[] = [];
  /** Done: the pages' limitations join the latest run record; with none yet, the caller that writes the first one adds them. */
  const finish = async () => {
    const prev = limitations.length ? await ledger.run(tenant) : null;
    if (prev) await ledger.write(tenant, empty(), runRecord({ ...prev, corpus: empty(), limitations: uniqueLimitations([...prev.limitations, ...limitations]) }));
    return { ...job, limitations: uniqueLimitations(limitations) };
  };
  const at = () => new Date(clock.now()).toISOString();
  const quarantine = (id: string, revision: string, errorClass: string, attempts: number) =>
    ({ table: 'quarantine' as const, rec: { id: hid('q', scope, id), scope, itemId: id, revision, errorClass, attempts: String(attempts), firstSeen: at(), lastSeen: at() } });

  // shortcut: reads the tenant's whole corpus once per job for stored parents and revisions; index by scope when corpora grow.
  const known = await ledger.corpus(tenant);
  const knownRevs = new Set(known.revisions.map((r) => r.id));
  // A tombstoned item is never re-read unless the source shows a revision authored after its delete.
  const tombs = new Map((await ledger.state(tenant, 'tombstone') as unknown as Tombstone[]).map((t) => [t.itemId, t]));
  const isBuried = (ref: ItemRef) => buried(tombs.get(itemId(ref)), ref.authoredAt);
  const maxBytes = connector.capabilities().limits.maxBytes;
  const retry = <T>(fn: () => Promise<T>, key: string) =>
    withRetry(fn, { clock, seed: `${o.seed ?? scope}:${key}`, deadline, callTimeoutMs: o.callTimeoutMs ?? 30_000 });

  /** Read and parse one changed item into the page's rows; failures become heads or quarantine entries. */
  async function stage(ch: Change, b: ReturnType<typeof builder>, heads: Head[], state: PageCommit['state']) {
    const ref = ch.ref;
    let bytes: Buffer | null;
    try {
      bytes = await retry(() => connector.read(ref), `${ref.nativeId}@${ref.revision}`);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      // 403 or ambiguous 404: hide and invalidate, never label deleted, never retry with other credentials.
      if (e.errorClass === 'forbidden' || e.errorClass === 'not-found') heads.push({ itemId: itemId(ref), lifecycle: 'hidden' });
      else state.push(quarantine(itemId(ref), ref.revision, e.errorClass, e.attempts));
      // Unsupported inputs are listed in quarantine but are not a gap in the scan (spec 007 US1).
      return e.errorClass === 'unsupported' ? undefined : reason(e.errorClass);
    }
    if (!bytes || bytes.length > maxBytes) { state.push(quarantine(itemId(ref), ref.revision, 'oversize', 1)); return reason('oversize'); }
    try { const text = canonicalText(bytes); if (ref.kind === 'page') extractMarkdown(text); } catch {
      state.push(quarantine(itemId(ref), ref.revision, 'malformed', 1));
      return reason('malformed');
    }
    if (ref.kind === 'page') {
      limitations.push(...addWikiVersion(b, ref.instance, { pageId: ref.nativeId, parent: ref.parent, version: Number(ref.revision), authoredAt: ref.authoredAt, bytes, isCurrent: false }, o.capturedAt));
    } else {
      const sep = ref.nativeId.indexOf(':');
      const it = fileItem(ref.instance, ref.nativeId.slice(0, sep), ref.nativeId.slice(sep + 1));
      b.itemFor(it.instance, it.nativeId, () => it);
      const rev = fileRevision(it, ref.revision, ref.authoredAt, bytes, o.capturedAt);
      b.c.revisions.push(rev);
      if (ch.op === 'rename' && ch.from && ch.from.nativeId !== ref.nativeId) {
        // A Git rename is a heuristic link for review, not a shared identity; the old path is not retired.
        const span = { id: hid('span', rev.id, 'whole'), revisionId: rev.id, selector: { bytes: [0, bytes.length] as [number, number] }, quoteDigest: sha256(bytes), sourceLocator: rev.sourceLocator };
        b.addSpan(span);
        b.addClaim({
          kind: 'proposed', subject: it.id, predicate: 'renamed-from', object: itemId(ch.from), state: 'current', env: 'source-only', validFrom: null, validTo: null,
          evidence: [span.id], premises: [], limitations: ['Git paths are revision-local: a rename is a link to review, not proof of one identity'],
          attrs: { review: 'pending', rule: 'worker/git-rename' }, createdBy: 'worker/git-rename1',
        });
      }
    }
    // The head carries the revision's scope: a moved item is authorized under its new parent, never the old one's grant.
    heads.push({ itemId: itemId(ref), currentRevision: revId(ref), lifecycle: 'active', parents: [ref.parent] });
  }

  await commit(empty(), [], [jobRow]);
  cp('lease');
  let restarted = false;
  const seen = new Set<string>();
  for (;;) {
    if (clock.now() >= deadline) return job; // the next run resumes from the stored cursor
    const since = job.watermark ? new Date(Date.parse(job.watermark) - (o.overlapMs ?? 120_000)).toISOString() : undefined;
    const cursor = job.cursor ?? undefined;
    let page;
    try {
      page = await retry(async () => phase === 'backfill' ? connector.discover(scope, cursor)
        : phase === 'incremental' ? connector.changes(scope, since, cursor) : connector.reconcile(scope, cursor), `${phase}:${cursor ?? ''}`);
    } catch (e) {
      if (!(e instanceof SourceError)) throw e;
      // Expired cursor: restart from the last durable watermark, never from an assumed next page.
      if (e.errorClass === 'expired' && job.cursor && !restarted) { restarted = true; job.cursor = null; continue; }
      reason(e.errorClass);
      job.state = 'failed';
      await commit(empty(), [], [jobRow, coverageRow()]);
      return job;
    }
    cp('page');
    if (page.completeness === 'partial') reason('truncated');
    const b = builder(o.mappings);
    const heads: Head[] = [];
    const state: PageCommit['state'] = [];
    let content: Change[];
    if (phase === 'backfill') {
      job.watermark ??= page.watermark ?? null; // pinned at the first page
      content = (page.entries as ItemRef[]).map((ref) => ({ op: 'upsert', at: ref.authoredAt, ref }));
    } else if (phase === 'incremental') {
      const changes = page.entries as Change[];
      // Revocations and deletes are applied first, in their own commit, before any content is read.
      const removals = changes.filter((ch) => REMOVALS.has(ch.op));
      if (removals.length) {
        // An authoritative delete hides now and tombstones (log first, then ledger); a revoke only hides. A Git path
        // removed at a commit is still in the repository's history, so it is marked deleted but its history is not purged.
        const dead = removals.filter((ch) => ch.op === 'delete' && ch.ref.kind !== 'file').map((ch) => tombstoneOf(itemId(ch.ref), ch.at, at(), o.epoch?.() ?? null));
        if (o.tombstoneLog) appendTombstones(o.tombstoneLog, tenant, dead);
        for (const t of dead) tombs.set(t.itemId, t);
        await commit(empty(), removals.map((ch) => ({ itemId: itemId(ch.ref), lifecycle: ch.op === 'delete' ? 'deleted' : 'hidden' })),
          dead.map((rec) => ({ table: 'tombstone', rec: { ...rec } })));
        cp('revoked');
      }
      content = changes.filter((ch, i) => !REMOVALS.has(ch.op) && !changes.slice(i + 1).some((x) => REMOVALS.has(x.op) && x.ref.nativeId === ch.ref.nativeId));
      if (page.watermark && (!job.watermark || Date.parse(page.watermark) > Date.parse(job.watermark))) job.watermark = page.watermark;
    } else {
      content = [];
      for (const { ref, accessState } of page.entries as { ref: ItemRef; accessState: string }[]) {
        seen.add(itemId(ref));
        if (isBuried(ref)) continue;
        if (accessState === 'denied') { heads.push({ itemId: itemId(ref), lifecycle: 'hidden' }); reason('forbidden'); }
        else if (knownRevs.has(revId(ref))) heads.push({ itemId: itemId(ref), currentRevision: revId(ref), lifecycle: 'active', parents: [ref.parent] });
        else content.push({ op: 'upsert', at: ref.authoredAt, ref }); // missed change: read it now
      }
      job.watermark = page.watermark ?? job.watermark;
    }
    for (const ch of content) if (!isBuried(ch.ref)) await stage(ch, b, heads, state);
    deriveTargetRules(b);
    b.c.entities = [...b.entities.values()];
    const last = !page.next;
    if (last && phase === 'reconcile' && !job.reasons.includes('truncated')) {
      // Missing from a complete listing: hidden pending confirmation; only an authoritative delete tombstones.
      // An item that failed to read (oversize, quarantined) does not make the listing incomplete.
      for (const it of known.items) if (it.instance === scope && it.lifecycle === 'active' && !seen.has(it.id)) {
        heads.push({ itemId: it.id, lifecycle: 'hidden' });
        state.push(quarantine(it.id, '', 'missing', 0));
      }
    }
    cp('staged');
    job.cursor = page.next ?? null;
    if (last) job.state = 'done';
    // Only a full scan may publish complete coverage; any failure publishes partial.
    const publish = (last && phase !== 'incremental') || job.reasons.length > 0;
    await commit(b.c, heads, [jobRow, ...state, ...(publish ? [coverageRow()] : [])]);
    cp('committed');
    if (last) return finish();
  }
}
