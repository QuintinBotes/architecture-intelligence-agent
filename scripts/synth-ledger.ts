#!/usr/bin/env node
// Synthetic large ledger (#95): pads a fixture ledger's tenant with one bulk commit of synthetic C#-like
// files in git-a/shop, shaped like a large monorepo ledger: ~31k items and revisions, ~3.25M spans,
// ~2.8M claims and ~315k entities, with long, highly repetitive locators, subjects, attrs and limitations.
// Everything is generated; no real code, company or person is named.
//   node src/cli.ts ingest-fixture --ledger <dir>        # the fixture's run, baseline and target (needs Proofmesh)
//   node scripts/synth-ledger.ts --ledger <dir> [--tenant t1] [--files 31000] [--spans 105] [--claims 90] [--entities 10]
// Then measure, e.g.: /usr/bin/time -l node src/cli.ts query --ledger <dir> --authority fixtures/checkout/authority.json --principal reviewer --concern "settlement"
// Lineage rows are not written: query-side commands never read them.
import { parseArgs } from 'node:util';
import { LocalLedger } from '../src/ledger/sqlite.ts';
import { col, table, toRow } from '../src/ledger/schema.ts';
import { hid, sha256 } from '../src/util.ts';

const { values: v } = parseArgs({ options: Object.fromEntries(['ledger', 'tenant', 'files', 'spans', 'claims', 'entities'].map((n) => [n, { type: 'string' as const }])) });
if (!v.ledger) { process.stderr.write('usage: node scripts/synth-ledger.ts --ledger <dir> [--tenant t1] [--files 31000] [--spans 105] [--claims 90] [--entities 10]\n'); process.exit(2); }
const tenant = v.tenant ?? 't1';
const [FILES, SPANS, CLAIMS, ENTS] = [Number(v.files ?? 31_000), Number(v.spans ?? 105), Number(v.claims ?? 90), Number(v.entities ?? 10)];

const AREAS = ['Billing', 'Settlement', 'Checkout', 'Inventory', 'Catalog', 'Shipping', 'Identity', 'Notifications', 'Reporting', 'Pricing'];
const LAYERS = ['Application', 'Domain', 'Infrastructure', 'Api'];
const SUBS = ['Handlers', 'Persistence/Configurations', 'Services', 'Models', 'Validators', 'Mappings'];
const NOUNS = ['InvoiceLine', 'Payment', 'Order', 'Customer', 'Refund', 'Ledger', 'Shipment', 'Account', 'Voucher', 'Statement'];
const ROLES = ['Configuration', 'Handler', 'Service', 'Repository', 'Validator', 'Mapper'];
const MEMBERS = ['Configure(EntityTypeBuilder)', 'HandleAsync(CancellationToken)', 'ExecuteAsync(Request, CancellationToken)', 'Validate(Command)', 'Map(Source)', 'GetByIdAsync(Guid)'];
const PREDICATES = ['calls', 'references', 'contains', 'dispatches_to', 'implements'];
const ATTRS = [
  { origin: 'static_analysis', resolution: 'resolved', rule: 'csharp_call' },
  { origin: 'static_analysis', resolution: 'resolved', rule: 'csharp_reference' },
  { origin: 'static_analysis', resolution: 'unresolved', rule: 'csharp_call' },
];
const EXTERNAL = ['System.Threading.Tasks.Task', 'Microsoft.EntityFrameworkCore.DbContext.SaveChangesAsync(CancellationToken)', 'System.Linq.Enumerable.Select'];
const LIMITATIONS = ['Static source evidence: production behavior unknown'];
const COMMIT = sha256('synthetic bulk commit').slice(7, 47);

const pathOf = (f: number) => {
  const area = AREAS[f % AREAS.length], layer = LAYERS[(f >> 3) % LAYERS.length], sub = SUBS[(f >> 5) % SUBS.length];
  return `src/Platform.Services.${area}/${layer}/${sub}/${area}${NOUNS[(f >> 7) % NOUNS.length]}${ROLES[f % ROLES.length]}${String(f).padStart(5, '0')}.cs`;
};
const qname = (f: number, e: number) => `${pathOf(f).slice(4, -3).replaceAll('/', '.')}.${MEMBERS[e % MEMBERS.length].replace('(', `${e}(`)}`;
const entityId = (f: number, e: number) => `code:${pathOf(f)}#${qname(f, e)}`;

const db = new LocalLedger(v.ledger).db(tenant);
const insert = (name: string) => {
  const t = table(name), fields = ['tenant', ...t.fields].map(col);
  const st = db.prepare(`INSERT INTO ${t.name} (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`);
  return (rec: Record<string, unknown>) => st.run(tenant, ...(toRow(t, rec) as never[]));
};
const put = { item: insert('item'), revision: insert('revision'), span: insert('span'), claim: insert('claim'), entity: insert('entity'), snapshot: insert('snapshot') };

const started = performance.now();
const revIds: string[] = [];
let quote = 0;
db.exec('BEGIN');
for (let f = 0; f < FILES; f++) {
  const path = pathOf(f), nativeId = `shop:${path}`;
  const itemId = hid('item', 'git-a', nativeId), revId = hid('rev', 'git-a', nativeId, COMMIT);
  const locator = `resolver:git-a/shop/${COMMIT}/${path}`;
  revIds.push(revId);
  put.item({ id: itemId, instance: 'git-a', nativeId, kind: 'file', parents: ['repo:shop'], lifecycle: 'active', currentRevision: revId });
  put.revision({
    id: revId, itemId, nativeRevision: COMMIT, capturedAt: '2026-11-30T00:00:00Z', authoredAt: '2026-11-01T00:00:00Z', mediaType: 'text/plain',
    bodyDigest: sha256(`body ${f}`), parserVersion: 'git-blob1', classification: 'internal', sourceLocator: locator, coverage: 'supported', title: path,
  });
  for (let e = 0; e < ENTS; e++) put.entity({ id: entityId(f, e), type: 'method', name: qname(f, e) });
  const spanIds: string[] = [];
  for (let s = 0, line = 1, byte = 0; s < SPANS; s++) {
    const len = 1 + (s % 7), bytes = 40 * len;
    const id = hid('span', revId, line, line + len - 1, byte, byte + bytes);
    put.span({ id, revisionId: revId, selector: { lines: [line, line + len - 1], bytes: [byte, byte + bytes] }, quoteDigest: sha256(String(quote++)), sourceLocator: `${locator}#L${line}-L${line + len - 1}` });
    spanIds.push(id);
    line += len; byte += bytes;
  }
  for (let k = 0; k < CLAIMS; k++) {
    const other = (f * 7919 + k * 104729) % FILES;
    const object = k % 4 === 3 ? EXTERNAL[k % EXTERNAL.length] : entityId(other, k % ENTS);
    const claim = {
      kind: 'observed', subject: entityId(f, k % ENTS), predicate: PREDICATES[k % PREDICATES.length], object, state: 'current', env: 'source-only',
      validFrom: null, validTo: null, evidence: [spanIds[k % SPANS]], premises: [], limitations: LIMITATIONS, attrs: ATTRS[k % ATTRS.length], createdBy: 'proofmesh:csharp@0.3.10',
    };
    put.claim({ id: hid('claim', claim.subject, claim.predicate, claim.object, claim.evidence), ...claim });
  }
  if (f % 1000 === 999) { db.exec('COMMIT'); db.exec('BEGIN'); process.stderr.write(`\r${f + 1}/${FILES} files`); }
}
put.snapshot({ id: hid('snap', 'git-a', 'shop', COMMIT), scope: 'git-a/shop', state: 'current', effectiveAt: '2026-11-01T00:00:00Z', revisionIds: revIds.sort(), label: `shop@${COMMIT.slice(0, 12)}` });
db.exec('COMMIT');
const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t} WHERE tenant = ?`).get(tenant) as { n: number }).n;
process.stderr.write(`\nwrote ${FILES} files in ${Math.round((performance.now() - started) / 1000)} s; ledger now holds `
  + `${['item', 'revision', 'span', 'claim', 'entity'].map((t) => `${count(t)} ${t === 'entity' ? 'entities' : t + 's'}`).join(', ')}\n`);
