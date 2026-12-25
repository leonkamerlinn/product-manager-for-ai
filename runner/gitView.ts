// The task's git state for the Agents window: its branch against the base, its commits, and every
// file changed since the base (committed or not) with its diff, within size limits. Git only reads
// here, with GIT_OPTIONAL_LOCKS=0, so a snapshot never holds a lock the agent working in the same
// worktree needs. Written beside the task's logs as git.json; nothing goes to Plan desk.
import { execFile } from 'node:child_process';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { covers, readIgnored } from './chat/ignored.ts';
import { namesSecretFile } from './secretFiles.ts';

export interface GitViewFile {
  path: string;
  status: 'M' | 'A' | 'D' | 'R' | 'U';
  /** Changed in the worktree and not committed (or not even added). */
  uncommitted: boolean;
  added: number | null;
  removed: number | null;
  binary: boolean;
  /** Its unified diff against the base; null for a binary or secret file, or one past the limits. */
  diff: string | null;
  /** The diff was left out for its size. */
  cut: boolean;
}

/** A task's worktree as a snapshot saw it. */
export interface GitView {
  at: string;
  branch: string;
  base: string;
  ahead: number;
  behind: number;
  worktree: string;
  commits: { sha: string; subject: string; at: string }[];
  files: GitViewFile[];
  /** How many files are not committed. */
  uncommitted: number;
  /** Some diffs were left out for their size. */
  cut: boolean;
}

const TIMEOUT_MS = 30_000;
const MAX_FILES = 5000;
/** Diffs asked for in one snapshot: each is a git of its own (about 7 ms), and the rest are listed only. */
const MAX_DIFFS = 300;
/** git's own diff: never a textconv driver (it may decrypt) nor an external diff tool. */
const DIFF = ['diff', '--no-renames', '--no-color', '--no-textconv', '--no-ext-diff', '--ignore-submodules=all'];

/**
 * The worktree's own settings that would run a command are switched off: the agent can write the
 * worktree's config, and a snapshot runs outside its session.
 */
const SAFE = [
  ...['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'core.sshCommand=false'],
  // A submodule has a config and attributes of its own: the snapshot does not go into one.
  ...['-c', 'diff.ignoreSubmodules=all', '-c', 'status.submoduleSummary=false', '-c', 'core.attributesFile=/dev/null'],
];

/** Git's empty tree: attributes are read from it, not from the worktree's `.gitattributes`. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function git(cwd: string, args: string[], more: string[] = []): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'git',
      [...SAFE, ...more, ...args],
      {
        cwd,
        timeout: TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_PAGER: 'cat', GIT_ATTR_SOURCE: EMPTY_TREE, LC_ALL: 'C' },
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
  // Too large to show: its size is enough, and nothing is read.
  if (st.size >= max) return { text: '', binary: false, size: st.size };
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
  /** False: which files, and how many lines of each, without the diffs themselves. */
  diffs?: boolean;
  /** A diff longer than this, in bytes, is left out (1 000 000). */
  perFile?: number;
  /** Diffs in all, in bytes (8 000 000): past it, files are listed only. */
  total?: number;
}): Promise<GitView> {
  const perFile = o.perFile ?? 1_000_000;
  const total = o.total ?? 8_000_000;
  // Every filter driver the config names (an included file's too) is switched off: a filter runs a
  // command on each file git reads, and the agent can write the worktree's config and attributes.
  // Exit code 1 is "none". Any other failure ends the snapshot: going on without the list would run them.
  const named = await git(o.worktree, ['config', '--name-only', '--get-regexp', '^filter\\.']).catch((e: { code?: unknown }) => {
    if (e.code === 1) return '';
    throw e;
  });
  const drivers = new Set(named.split('\n').map((k) => /^filter\.(.+)\.[^.]+$/.exec(k.trim())?.[1]).filter((n): n is string => !!n));
  const off = [...drivers].flatMap((d) => ['-c', `filter.${d}.clean=cat`, '-c', `filter.${d}.smudge=cat`, '-c', `filter.${d}.process=`, '-c', `filter.${d}.required=false`]);
  const g = (args: string[]) => git(o.worktree, args, off);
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
  const left = covers(readIgnored(o.worktree).left);
  const status = (await g(['status', '-z', '--porcelain=v1', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'])).split('\0').filter((e) => e && !(e.startsWith('?? ') && left(e.slice(3))));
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
  let asked = 0;
  for (const f of files) {
    if (f.binary || namesSecretFile(`/${f.path}`)) continue;
    // Past the budget no more diffs are asked for: a thousand files must not mean a thousand gits.
    if (spent >= total || asked >= MAX_DIFFS) {
      f.cut = true;
      continue;
    }
    asked++;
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
        if (o.diffs === false) continue;
        diff = await g([...DIFF, mergeBase, '--', f.path]);
      }
      if (o.diffs === false) continue;
      const bytes = Buffer.byteLength(diff);
      if (bytes > perFile || spent + bytes > total) {
        f.cut = true;
        continue;
      }
      spent += bytes;
      f.diff = diff;
    } catch {
      // one file that cannot be read is listed without its diff; the snapshot goes on
    }
  }

  return {
    at: new Date((o.now ?? Date.now)()).toISOString(),
    branch: o.branch,
    base: o.base,
    ahead: ahead || 0,
    behind: behind || 0,
    worktree: o.worktree,
    commits,
    files,
    uncommitted: files.filter((f) => f.uncommitted).length,
    cut: files.some((f) => f.cut),
  };
}

/** Where a task's git state is written: `logs/task-<id>/git.json`. */
export function gitPath(home: string, taskId: number): string {
  return join(home, 'logs', `task-${taskId}`, 'git.json');
}

/** A view as the file holds it. */
export function gitJson(view: GitView): string {
  return `${JSON.stringify(view, null, 2).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
}

/** Writes the view whole: aside, then moved into place, so the app never reads half a file. */
export function writeGitView(home: string, taskId: number, view: GitView): void {
  const path = gitPath(home, taskId);
  mkdirSync(dirname(path), { recursive: true });
  const aside = `${path}.${process.pid}`;
  writeFileSync(aside, gitJson(view));
  renameSync(aside, path);
}
