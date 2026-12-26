// Tells when something in a folder changed, once for a burst. What packages and git's own store do
// inside does not count; a commit or a switch of branch does.
import { readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Of git's own: what is staged, and the branch. A commit that changes no file, or only the words of
 * the last one, may leave all three as they are (git on Linux does), but it always locks HEAD.
 */
const OF_GIT = ['index', 'HEAD', 'ORIG_HEAD', 'HEAD.lock'];

/** A copy's git folder is not in it: a file there says where. */
function gitFolder(root: string): string | null {
  try {
    const at = /^gitdir: (.+)$/m.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1];
    return at ? resolve(root, at) : null;
  } catch {
    // A folder of its own, or no git.
    return null;
  }
}

function quiet(path: string): boolean {
  const parts = path.split('/');
  if (parts.includes('node_modules') || parts.at(-1) === '.DS_Store') return true;
  const git = parts.indexOf('.git');
  return git >= 0 && !(parts.length === git + 2 && OF_GIT.includes(parts[git + 1]));
}

/** Which folder is at a path now: another one there later is another number. */
function which(path: string): number | null {
  try {
    return statSync(path).ino;
  } catch {
    return null;
  }
}

/** It may be gone when it is asked for or go away later: it is watched again once there is one. */
export function watchFolder(root: string, onChange: () => void, waitMs = 250, lookMs = 2000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const told = () => {
    // Not put off by the next change: a build that writes for a minute shows as it goes.
    timer ??= setTimeout(() => {
      timer = undefined;
      onChange();
    }, waitMs);
  };
  let watchers: FSWatcher[] = [];
  const close = () => {
    for (const w of watchers) w.close();
    watchers = [];
  };
  const begin = (path: string, recursive: boolean, counts: (name: string | null) => boolean) => {
    try {
      const w = watch(path, { recursive }, (_event, name) => counts(name) && told());
      // The folder was removed.
      w.on('error', () => w.close());
      watchers.push(w);
    } catch {
      // It is not there: the next look sees when it is.
    }
  };
  let last: string | null = null;
  const look = () => {
    const git = gitFolder(root);
    const now = [which(root), git, git && which(git)].join();
    if (now === last) return;
    close();
    begin(root, true, (name) => !(name && quiet(name)));
    if (git) begin(git, false, (name) => !name || OF_GIT.includes(name));
    if (last !== null) told();
    last = now;
  };
  look();
  const looking = setInterval(look, lookMs);
  return () => {
    clearInterval(looking);
    clearTimeout(timer);
    close();
  };
}
