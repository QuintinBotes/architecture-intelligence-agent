// #41: compare reads approval status and target date from the claims a row cites, and keeps
// conflicting target claims as one disputed, review-required row. Synthetic corpus, no fixture.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compare } from '../src/analysis.ts';
import type { Claim, Corpus, Snapshot } from '../src/model.ts';

const ASOF = '2026-12-03T00:00:00Z';
type Over = Partial<Claim> & { id: string; attrs: Record<string, string> };
const claim = (span: string, o: Over): Claim => ({
  kind: 'declared', subject: 'component:a', predicate: 'interacts', object: 'component:b', state: 'target', env: 'production',
  validFrom: null, validTo: null, evidence: [span], premises: [], limitations: [], createdBy: 'test', ...o,
});

/** Baseline: a calls b synchronously. Target: the given claims, each on its own revision of one page. */
function corpus(target: Over[]): { view: Corpus; b: Snapshot; t: Snapshot } {
  const rev = (id: string) => ({ id, itemId: 'item', nativeRevision: id, capturedAt: ASOF, authoredAt: null, mediaType: 'text/markdown', bodyDigest: 'sha256:0', parserVersion: 'test', classification: 'internal' as const, sourceLocator: `resolver:x.test/${id}`, coverage: 'supported' as const, title: null });
  const span = (id: string, revisionId: string) => ({ id, revisionId, selector: {}, quoteDigest: 'sha256:0', sourceLocator: `resolver:x.test/${id}` });
  const tRevs = target.map((_, i) => `rt${i}`);
  return {
    view: {
      items: [], revisions: [rev('rb'), ...tRevs.map(rev)], spans: [span('sb', 'rb'), ...tRevs.map((r, i) => span(`st${i}`, r))],
      claims: [claim('sb', { id: 'kb', kind: 'observed', state: 'current', env: 'source-only', attrs: { style: 'sync-http' } }), ...target.map((o, i) => claim(`st${i}`, o))],
      entities: [{ id: 'component:a', type: 'component', name: 'a' }, { id: 'component:b', type: 'component', name: 'b' }, { id: 'event:e', type: 'event', name: 'E' }],
      snapshots: [],
    },
    b: { id: 'snap-b', scope: 'b', state: 'current', effectiveAt: ASOF, revisionIds: ['rb'], label: 'baseline' },
    t: { id: 'snap-t', scope: 't', state: 'target', effectiveAt: ASOF, revisionIds: tRevs, label: 'target' },
  };
}
const row = (target: Over[]) => {
  const { view, b, t } = corpus(target);
  return compare(view, b, t, ASOF).find((r) => r.subject === 'a → b')!;
};
const ASYNC = { style: 'async-event', approval: 'accepted', targetDate: '2027-Q1' };

describe('compare: conflicting target claims (#41)', () => {
  test('a target stating both a sync and an async style is disputed, both kept, not retained', () => {
    const r = row([
      { id: 'kt1', validFrom: '2027-01-01', attrs: { ...ASYNC, style: 'sync' } },
      { id: 'kt2', validFrom: '2027-01-01', attrs: ASYNC },
    ]);
    assert.equal(r.classification, 'disputed');
    assert.deepEqual(r.target.claimIds, ['kt1', 'kt2']);
    assert.match(r.verdict, /^Requires review/);
  });

  test('target claims for one pair that disagree on approval status or date are disputed', () => {
    for (const second of [{ ...ASYNC, approval: 'proposed' }, { ...ASYNC, targetDate: '2028-Q1' }]) {
      const r = row([
        { id: 'kt1', validFrom: '2027-01-01', attrs: ASYNC },
        { id: 'kt2', validFrom: second.targetDate === '2028-Q1' ? '2028-01-01' : '2027-01-01', attrs: second },
      ]);
      assert.equal(r.classification, 'disputed', JSON.stringify(second));
      assert.deepEqual(r.target.claimIds, ['kt1', 'kt2']);
    }
  });

  test('approval status and target date come from the cited claim, not the first declared one', () => {
    // An unrelated declared target claim comes first, with another status and a date but no validFrom.
    const r = row([
      { id: 'k0', predicate: 'publishes', object: 'event:e', attrs: { approval: 'proposed', targetDate: '2031-Q1' } },
      { id: 'kt', validFrom: '2027-01-01', attrs: ASYNC },
    ]);
    assert.equal(r.classification, 'changed');
    assert.deepEqual(r.target.claimIds, ['kt']);
    assert.match(r.target.text, /per approved target\.$/);
    assert.match(r.verdict, /the approved target specifies/);
    assert.match(r.verdict, /Target date 2027-Q1 not yet due\./);
  });

  test('an inferred target claim takes its status and date from the declared premise it rests on', () => {
    const r = row([
      { id: 'kd', predicate: 'publishes', object: 'event:e', validFrom: '2027-01-01', attrs: { approval: 'accepted', targetDate: '2027-Q1' } },
      { id: 'ki', kind: 'inferred', evidence: [], premises: ['kd'], validFrom: '2027-01-01', attrs: { style: 'async-event', via: 'event:e', approval: 'accepted' } },
    ]);
    assert.equal(r.classification, 'changed');
    assert.match(r.verdict, /approved target specifies asynchronous event\. Target date 2027-Q1 not yet due\./);
  });
});
