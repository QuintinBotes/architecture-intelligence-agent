// Issue #70 (R3): md2 reads fenced mermaid sequence diagrams in interpreted sections, and ingest says
// how many sentences of which section it did not read. Synthetic names only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWikiVersion, builder, fixturePath, loadJson, type Mappings } from '../src/ingest.ts';

const ADR = `---
id: ADR-70
status: accepted
---
# ADR-70 Settlement over a sequence

## Decision

In production, checkout publishes SettlementRequested.
We keep the old path for a quarter. Retries are bounded.

\`\`\`mermaid
sequenceDiagram
  participant C as Checkout
  participant S as settlement
  participant Q as Order Queue
  C->>S: authorize
  C-)Q: SettlementRequested
  S->>S: self check
  C->>Fraud Desk: score
  S-->>C: ok
  Note over C,S: not read
\`\`\`

\`\`\`sh
checkout publishes SettlementRequested. not a statement.
\`\`\`
`;

test('a decision record with a sequence diagram and prose yields the diagram claims and the uninterpreted count', () => {
  const b = builder(loadJson<Mappings>(fixturePath('checkout', 'mappings.json')));
  const lim = addWikiVersion(b, 'wiki-t', { pageId: '70', parent: 'space-T', version: 1, authoredAt: '2026-12-01T00:00:00Z', bytes: Buffer.from(ADR), isCurrent: true }, '2026-12-01T00:00:00Z');
  const lines = ADR.split('\n');
  const declared = b.c.claims.filter((k) => k.kind === 'declared' && k.predicate !== 'status').map((k) => {
    const [line] = b.c.spans.find((s) => s.id === k.evidence[0])!.selector.lines!;
    return `${k.subject} ${k.predicate} ${k.object} ${k.attrs.style} ${k.env} @${lines[line - 1].trim()}`;
  });
  assert.deepEqual(declared.sort(), [
    'component:checkout calls component:settlement sync production @C->>S: authorize',
    'component:checkout publishes event:SettlementRequested async-event production @C-)Q: SettlementRequested',
    'component:checkout publishes event:SettlementRequested async-event production @In production, checkout publishes SettlementRequested.',
  ]);
  // Two prose sentences, a self-arrow, an unmapped participant, a dotted reply, a note and the code block line.
  assert.deepEqual(lim.map((l) => l.text), ['resolver:wiki-t/70/1: 7 sentences in "Decision" were not interpreted (md2)']);
  assert.equal(b.c.revisions[0].coverage, 'partial');
  assert.ok(!b.c.claims.some((k) => k.object.includes('Fraud')), 'an unmapped participant is counted, not guessed');
});
