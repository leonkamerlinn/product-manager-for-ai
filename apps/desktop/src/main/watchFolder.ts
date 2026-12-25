// Tells when something in a folder changed, once for a burst. What packages and git's own store do
// inside does not count; a commit or a switch of branch does.
import { watch } from 'node:fs';

function quiet(path: string): boolean {
  const parts = path.split('/');
  if (parts.includes('node_modules') || parts.at(-1) === '.DS_Store') return true;
  const git = parts.indexOf('.git');
  return git >= 0 && !(parts.length === git + 2 && ['index', 'HEAD'].includes(parts[git + 1]));
}

export function watchFolder(root: string, onChange: () => void, waitMs = 250): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher = watch(root, { recursive: true }, (_event, name) => {
    if (name && quiet(name.toString())) return;
    // Not put off by the next change: a build that writes for a minute shows as it goes.
    timer ??= setTimeout(() => {
      timer = undefined;
      onChange();
    }, waitMs);
  });
  // The folder was removed.
  watcher.on('error', () => watcher.close());
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}
