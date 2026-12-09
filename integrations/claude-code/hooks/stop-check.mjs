#!/usr/bin/env node
// Opt-in Stop hook (ADR-015): when ARCHINTEL_STOP_HOOK=1 and the working tree differs from HEAD, check the working
// tree against HEAD (local mode, `--worktree`, ratchet) and keep Claude working on any due MUST failure the edit
// newly introduced or changed. Read-only: it writes only its own temporary directory. Anything it cannot decide
// (no git, no accepted record, archintel missing or failing) lets Claude stop and says nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.ARCHINTEL_STOP_HOOK !== '1') process.exit(0);
let input = {};
try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
if (input.stop_hook_active) process.exit(0); // told once already this turn: never loop
const cwd = input.cwd || process.cwd();
let dirty = '';
try { dirty = execFileSync('git', ['-C', cwd, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { process.exit(0); }
if (!dirty) process.exit(0); // nothing edited since HEAD

const bin = process.env.ARCHINTEL_BIN || 'archintel', adrDir = process.env.ARCHINTEL_ADR_DIR || 'docs/adr';
const tmp = mkdtempSync(join(tmpdir(), 'archintel-stop-'));
let reason;
try { reason = check(); } finally { rmSync(tmp, { recursive: true, force: true }); }
if (reason) process.stdout.write(JSON.stringify({ decision: 'block', reason }));

/** The reason to keep Claude working, or undefined to let it stop. */
function check() {
  const head = join(tmp, 'head.sarif'), now = join(tmp, 'worktree.sarif');
  // One Proofmesh data directory for both runs (#205): the second indexes only what the edit changed.
  const run = (args) => spawnSync(bin, ['check', '--repo', cwd, '--adr-dir', adrDir, '--proofmesh-data', join(tmp, 'proofmesh'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000 });
  run(['--out', head]);
  if (!existsSync(head)) return undefined; // no accepted record, or archintel could not run
  const r = run(['--worktree', '--baseline-sarif', head, '--fail-on', 'new', '--out', now]);
  if (r.status !== 1 || !existsSync(now)) return undefined;
  const results = JSON.parse(readFileSync(now, 'utf8')).runs[0].results
    .filter((x) => x.level === 'error' && !x.suppressions?.length && (x.baselineState === 'new' || x.baselineState === 'updated'));
  if (!results.length) return undefined;
  const where = (x) => { const l = x.locations?.[0]?.physicalLocation; return l ? `${l.artifactLocation.uri}${l.region ? `:${l.region.startLine}` : ''}` : 'no location'; };
  const lines = results.slice(0, 20).map((x) => `- ${x.ruleId} at ${where(x)}: ${x.properties?.baseline || x.message.text}`);
  if (results.length > 20) lines.push(`- and ${results.length - 20} more`);
  return `archintel: your uncommitted changes break ${results.length === 1 ? 'a MUST architecture rule' : `MUST architecture rules in ${results.length} places`} that held at HEAD:\n${lines.join('\n')}\n`
    + `Fix them, or tell the user why the rule should change. Check again with: archintel check --repo . --worktree --adr-dir ${adrDir}`;
}
