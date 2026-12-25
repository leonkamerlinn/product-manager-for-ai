// Tells when something in a folder changed, once for a burst. What packages and git's own store do
// inside does not count; a commit or a switch of branch does.
import { readFileSync, watch, type FSWatcher } from 'node:fs';
import { join, resolve } from 'node:path';

/** Of git's own: what is staged, and the branch. */
const OF_GIT = ['index', 'HEAD', 'ORIG_HEAD'];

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

export function watchFolder(root: string, onChange: () => void, waitMs = 250): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const told = () => {
    // Not put off by the next change: a build that writes for a minute shows as it goes.
    timer ??= setTimeout(() => {
      timer = undefined;
      onChange();
    }, waitMs);
  };
  const watchers: FSWatcher[] = [watch(root, { recursive: true }, (_event, name) => !(name && quiet(name.toString())) && told())];
  const git = gitFolder(root);
  if (git) watchers.push(watch(git, (_event, name) => (!name || OF_GIT.includes(name.toString())) && told()));
  // The folder was removed.
  for (const w of watchers) w.on('error', () => w.close());
  return () => {
    clearTimeout(timer);
    for (const w of watchers) w.close();
  };
}
