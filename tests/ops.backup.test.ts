// Feature 016 US3: backup and restore drill into an isolated location (R9, SC-001, FR-002).
// PostgreSQL runs when ARCHINTEL_PG_URL (a superuser URL) is set; pg_dump/pg_restore run through Docker.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { drillLocal, drillPg } from '../scripts/backup.ts';
import { ingestFixture, type FixtureRun } from '../src/demo.ts';
import { SCHEMA_VERSION } from '../src/ledger/schema.ts';

const PG = process.env.ARCHINTEL_PG_URL;
if (process.env.CI && !PG) throw new Error('ARCHINTEL_PG_URL must be set in CI: the restore drill may not skip');

let run: FixtureRun;
before(async () => { run = await ingestFixture(); });
after(() => run.cleanup());

describe('restore drill', () => {
  test('local: a backup restored into a fresh directory has the same schema version and corpus', async () => {
    const work = mkdtempSync(join(tmpdir(), 'archintel-drill-'));
    const r = await drillLocal(run.produced, run.tenant, work);
    assert.equal(r.schemaVersion, SCHEMA_VERSION);
    assert.equal(r.corpusEqual, true);
    assert.ok(r.backupMs >= 0 && r.restoreMs >= 0 && r.bytes > 0);
    assert.ok(readdirSync(join(work, 'restored')).includes(`${run.tenant}.db`), 'restored into the isolated location');
    assert.ok(existsSync(join(work, 'source', `${run.tenant}.db`)), 'source untouched');
  });

  test('postgres: pg_dump / pg_restore into a separate database keeps schema, corpus and row-level security', { skip: !PG && 'ARCHINTEL_PG_URL not set' }, async () => {
    const r = await drillPg(run.produced, run.tenant, PG!, mkdtempSync(join(tmpdir(), 'archintel-drill-pg-')));
    assert.equal(r.schemaVersion, SCHEMA_VERSION);
    assert.equal(r.corpusEqual, true);
    assert.equal(r.rowSecurityForced, true);
    assert.ok(r.bytes > 0);
  });
});
