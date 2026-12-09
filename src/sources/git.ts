import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandLog } from '../util.ts';

// Plumbing only: no checkout, hooks, filters, submodules or config from the analyzed repository.
const SAFE_ENV = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
  HOME: '/nonexistent',
};
const MAX_BLOB = 1024 * 1024; // pilot cap: >1 MiB text is flagged, not truncated

export function git(repo: string, args: string[], extraEnv: Record<string, string> = {}, input?: string): Buffer {
  commandLog.push(`git ${args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') ?? ''}`);
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd: repo,
    env: { ...SAFE_ENV, ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input }),
  });
}

/**
 * The invoking user's own ignore file (`core.excludesFile`, else git's XDG default), as a `-c` option: git here runs
 * without global configuration, so without this a file the user ignores everywhere would count as a change (#200).
 * Only the path is read from their configuration; nothing else from it applies.
 */
export function userExcludes(): string[] {
  const home = process.env.HOME ?? '/nonexistent', xdg = process.env.XDG_CONFIG_HOME || join(home, '.config');
  let file = '';
  try { file = execFileSync('git', ['config', '--global', '--path', 'core.excludesFile'], { env: { PATH: SAFE_ENV.PATH, HOME: home, XDG_CONFIG_HOME: xdg }, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* unset */ }
  file ||= join(xdg, 'git', 'ignore');
  return existsSync(file) ? ['-c', `core.excludesFile=${file}`] : [];
}

/**
 * #200: the working tree as a commit on HEAD, through a copy of the index: no ref, the index and no checkout file
 * change. Untracked files are included and ignored ones are not. Its objects join the store unreferenced, as with
 * `git stash create`, until git gc prunes them.
 */
export function worktreeCommit(repo: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'archintel-index-'));
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    const real = resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).toString().trim());
    if (existsSync(real)) copyFileSync(real, env.GIT_INDEX_FILE); // its stat cache spares hashing unchanged files
    git(repo, [...userExcludes(), 'add', '-A'], env);
    const tree = git(repo, ['write-tree'], env).toString().trim();
    const who = { GIT_AUTHOR_NAME: 'archintel', GIT_AUTHOR_EMAIL: 'archintel@localhost', GIT_COMMITTER_NAME: 'archintel', GIT_COMMITTER_EMAIL: 'archintel@localhost' };
    return git(repo, ['commit-tree', tree, '-p', 'HEAD', '-m', 'archintel: working tree'], who).toString().trim();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const resolveCommit = (repo: string, rev: string): string =>
  git(repo, ['rev-parse', '--verify', `${rev}^{commit}`]).toString().trim();

export interface TreeEntry { path: string; blob: string; size: number }

/** Every blob at a pinned commit; complete or it throws. */
export function listTree(repo: string, commit: string): TreeEntry[] {
  const out = git(repo, ['ls-tree', '-r', '-z', '--long', '--full-tree', commit]).toString();
  return out.split('\0').filter(Boolean).flatMap((line) => {
    const [meta, path] = line.split('\t');
    const [mode, type, blob, size] = meta.trim().split(/\s+/);
    // Submodules (commit), symlinks (120000) and anything not a regular blob are excluded.
    if (type !== 'blob' || mode === '120000') return [];
    return [{ path, blob, size: Number(size) }];
  });
}

export function readBlob(repo: string, blob: string, size: number): Buffer | null {
  if (size > MAX_BLOB) return null;
  return git(repo, ['cat-file', 'blob', blob]);
}

const BATCH_BYTES = 32 * 1024 * 1024; // under git()'s 64 MiB output buffer, with room for the headers

/**
 * Many blobs through `git cat-file --batch`, one process per ~32 MiB instead of one per file (#181). In the order
 * given; null for a blob over the size cap, as readBlob. Throws if git reports a blob missing.
 */
export function readBlobs(repo: string, entries: { blob: string; size: number }[]): (Buffer | null)[] {
  const out: (Buffer | null)[] = entries.map(() => null);
  const wanted = entries.map((e, i) => [e, i] as const).filter(([e]) => e.size <= MAX_BLOB);
  for (let start = 0; start < wanted.length;) {
    let end = start, bytes = 0;
    while (end < wanted.length && (end === start || bytes + wanted[end][0].size <= BATCH_BYTES)) bytes += wanted[end++][0].size;
    const batch = wanted.slice(start, end);
    const buf = git(repo, ['cat-file', '--batch'], {}, batch.map(([e]) => e.blob).join('\n') + '\n');
    let at = 0;
    for (const [e, i] of batch) {
      const nl = buf.indexOf(10, at);
      const [oid, type, size] = buf.subarray(at, nl).toString().split(' ');
      if (oid !== e.blob || type !== 'blob') throw new Error(`git cat-file --batch: expected blob ${e.blob}, got ${buf.subarray(at, nl).toString()}`);
      out[i] = buf.subarray(nl + 1, nl + 1 + Number(size));
      at = nl + 1 + Number(size) + 1; // content, then a newline
    }
    start = end;
  }
  return out;
}

export interface CommitInfo { sha: string; authoredAt: string; parents: string[] }
export function commitInfo(repo: string, commit: string): CommitInfo {
  const [sha, at, parents] = git(repo, ['show', '-s', '--format=%H%x00%aI%x00%P', commit]).toString().trim().split('\0');
  return { sha, authoredAt: new Date(at).toISOString(), parents: parents ? parents.split(' ') : [] };
}

/**
 * Build the synthetic fixture repository deterministically: commit A from `<fixture>/repo/A`,
 * commit B adds `<fixture>/repo/B`. Same bytes, author and dates give the same SHAs everywhere.
 */
export function buildFixtureRepo(fixtureDir: string, dest: string): { A: string; B: string } {
  mkdirSync(dest, { recursive: true });
  const env = {
    GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@x.test',
    GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@x.test',
  };
  git(dest, ['init', '-q', '-b', 'main']);
  const commit = (dir: string, msg: string, date: string) => {
    cpSync(join(fixtureDir, 'repo', dir), dest, { recursive: true });
    git(dest, ['add', '-A']);
    git(dest, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg], { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    return resolveCommit(dest, 'HEAD');
  };
  const A = commit('A', 'A: checkout and settlement', '2026-11-02T10:00:00Z');
  const B = commit('B', 'B: checkout deployment manifest', '2026-11-20T10:00:00Z');
  return { A, B };
}
