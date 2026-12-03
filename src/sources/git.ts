import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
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

export function git(repo: string, args: string[], extraEnv: Record<string, string> = {}): Buffer {
  commandLog.push(`git ${args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') ?? ''}`);
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    cwd: repo,
    env: { ...SAFE_ENV, ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
