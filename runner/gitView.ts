// The task's git state for the task page: its branch against the base, its commits, and every
// file changed since the base (committed or not) with its diff, within size limits and cleaned of
// known secret shapes. Git only reads here, with GIT_OPTIONAL_LOCKS=0, so the snapshot never holds
// a lock the agent working in the same worktree needs.
import { execFile } from 'node:child_process';
import { closeSync, constants, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { GitView, GitViewFile } from '../server/domain/types.ts';
import { namesSecretFile, redact } from './redact.ts';

const TIMEOUT_MS = 30_000;
const MAX_FILES = 5000;
/** What a snapshot may come to in bytes: Plan desk takes 512 KB, with the call's own fields around it. */
const MAX_BYTES = 480_000;
/** git's own diff: never a textconv driver (it may decrypt) nor an external diff tool. */
const DIFF = ['diff', '--no-renames', '--no-color', '--no-textconv', '--no-ext-diff'];

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C' },
      },
      (error, stdout) => (error ? fail(error) : done(stdout)),
    );
  });
}

/**
 * The first `max` bytes of an untracked plain file inside the worktree; null for anything else (a
 * link, a folder, a nested repository), which is listed and never read: a link may point anywhere.
 */
function head(worktree: string, path: string, max: number): { text: string; binary: boolean; size: number } | null {
  const full = join(worktree, path);
  const st = lstatSync(full);
  if (!st.isFile() || !realpathSync(full).startsWith(realpathSync(worktree) + sep)) return null;
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buf = Buffer.alloc(Math.min(st.size, max));
    readSync(fd, buf, 0, buf.length, 0);
    return { text: buf.toString('utf8'), binary: buf.includes(0), size: st.size };
  } finally {
    closeSync(fd);
  }
}

const lineCount = (text: string) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);

export async function gitSnapshot(o: {
  worktree: string;
  branch: string;
  base: string;
  now?: () => number;
  /** A diff longer than this is left out (64 000). */
  perFile?: number;
  /** Diffs in all (400 000): past it, files are listed only. */
  total?: number;
}): Promise<GitView> {
  const perFile = o.perFile ?? 64_000;
  const total = o.total ?? 400_000;
  const g = (args: string[]) => git(o.worktree, args);
  const mergeBase = (await g(['merge-base', o.base, 'HEAD'])).trim();
  const [behind, ahead] = (await g(['rev-list', '--left-right', '--count', `${o.base}...HEAD`])).trim().split(/\s+/).map(Number);
  const commits = (await g(['log', '-n', '30', '-z', '--format=%H%x1f%s%x1f%cI', `${o.base}..HEAD`]))
    .split('\0')
    .filter(Boolean)
    .map((rec) => {
      const [sha, subject, at] = rec.split('\x1f');
      return { sha: sha.trim(), subject, at };
    });

  // What is not committed: anything `status` names (untracked files are "??").
  const status = (await g(['status', '-z', '--porcelain=v1', '--untracked-files=all', '--no-renames'])).split('\0').filter(Boolean);
  const uncommitted = new Set(status.map((e) => e.slice(3)));
  const untracked = status.filter((e) => e.startsWith('?? ')).map((e) => e.slice(3));

  // Every tracked file changed between the base and the worktree, staged or not.
  const nameStatus = (await g([...DIFF, '-z', '--name-status', mergeBase])).split('\0').filter(Boolean);
  const numstat = (await g([...DIFF, '-z', '--numstat', mergeBase])).split('\0').filter(Boolean);
  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (const rec of numstat) {
    const [added, removed, ...rest] = rec.split('\t');
    counts.set(rest.join('\t'), { added: added === '-' ? null : Number(added), removed: removed === '-' ? null : Number(removed) });
  }

  const files: GitViewFile[] = [];
  for (let i = 0; i + 1 < nameStatus.length && files.length < MAX_FILES; i += 2) {
    const path = nameStatus[i + 1];
    const c = counts.get(path) ?? { added: null, removed: null };
    const s = nameStatus[i][0];
    files.push({
      path,
      status: (['M', 'A', 'D', 'R'].includes(s) ? s : 'U') as GitViewFile['status'],
      uncommitted: uncommitted.has(path),
      added: c.added,
      removed: c.removed,
      binary: c.added === null && c.removed === null,
      diff: null,
      cut: false,
    });
  }
  for (const path of untracked) {
    if (files.length >= MAX_FILES) break;
    files.push({ path, status: 'A', uncommitted: true, added: null, removed: 0, binary: false, diff: null, cut: false });
  }

  const untrackedSet = new Set(untracked);
  let spent = 0;
  for (const f of files) {
    if (f.binary || namesSecretFile(`/${f.path}`)) continue;
    // Past the budget no more diffs are asked for: a thousand files must not mean a thousand gits.
    if (spent >= total) {
      f.cut = true;
      continue;
    }
    try {
      let diff: string;
      if (untrackedSet.has(f.path)) {
        const h = head(o.worktree, f.path, perFile + 1);
        if (!h) continue;
        if (h.binary) {
          f.binary = true;
          continue;
        }
        if (h.size > perFile) {
          f.cut = true;
          continue;
        }
        f.added = lineCount(h.text);
        const lines = h.text.replace(/\n$/, '').split('\n');
        diff = `--- /dev/null\n+++ b/${f.path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
      } else {
        diff = await g([...DIFF, mergeBase, '--', f.path]);
      }
      const bytes = Buffer.byteLength(diff);
      if (bytes > perFile || spent + bytes > total) {
        f.cut = true;
        continue;
      }
      spent += bytes;
      f.diff = redact(diff);
    } catch {
      // one file that cannot be read is listed without its diff; the snapshot goes on
    }
  }

  const view: GitView = {
    at: new Date((o.now ?? Date.now)()).toISOString(),
    branch: o.branch,
    base: o.base,
    ahead: ahead || 0,
    behind: behind || 0,
    worktree: o.worktree,
    commits,
    files,
    uncommitted: files.filter((f) => f.uncommitted).length,
    cut: false,
  };
  return fit(view);
}

/** The view within MAX_BYTES of JSON: diffs go first (in order, as long as they fit), then the end of the list. */
function fit(view: GitView): GitView {
  const bare = (v: GitView) => Buffer.byteLength(JSON.stringify({ ...v, files: v.files.map((f) => ({ ...f, diff: null })) }));
  let base = bare(view);
  while (base > MAX_BYTES && view.files.length) {
    view.files = view.files.slice(0, Math.floor(view.files.length * (MAX_BYTES / base) * 0.95));
    view.cut = true;
    base = bare(view);
  }
  let room = MAX_BYTES - base;
  for (const f of view.files) {
    if (f.diff === null) continue;
    const cost = Buffer.byteLength(JSON.stringify(f.diff)) - 4;
    if (cost <= room) room -= cost;
    else {
      f.diff = null;
      f.cut = true;
    }
  }
  if (view.files.some((f) => f.cut)) view.cut = true;
  return view;
}
