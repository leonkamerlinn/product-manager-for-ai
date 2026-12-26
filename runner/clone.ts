// A clone from GitHub that is there whole or not at all: it is made in a hidden folder beside its
// place, and renamed when it is complete.
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { REPOSITORY, run } from './github.ts';

/** Finder leaves it in a folder it had open, and shows that folder as empty. */
const FINDERS = '.DS_Store';

/** Why a clone cannot go to a folder; null when it can. */
export function cloneProblem(target: string): string | null {
  if (!existsSync(dirname(target))) return `The folder ${dirname(target)} is not there.`;
  if (!existsSync(target)) return null;
  if (!statSync(target).isDirectory()) return `${target} is a file.`;
  return readdirSync(target).some((name) => name !== FINDERS) ? `${target} is not empty. Choose another folder, or move what is in it.` : null;
}

export async function cloneInto(o: { repository: string; target: string; gh?: string; signal?: AbortSignal }): Promise<void> {
  const { repository, target } = o;
  if (!REPOSITORY.test(repository)) throw new Error(`"${repository}" is no repository on GitHub: write owner/name.`);
  const problem = cloneProblem(target);
  if (problem) throw new Error(problem);
  const hidden = join(dirname(target), `.${basename(target)}.plandesk-clone`);
  const clear = () => rmSync(hidden, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  // Left by a clone that a crash cut short.
  clear();
  try {
    await run(o.gh ?? 'gh', ['repo', 'clone', repository, hidden], { signal: o.signal });
    // Something may have come there meanwhile.
    const late = cloneProblem(target);
    if (late) throw new Error(late);
    // Onto an empty folder too.
    rmSync(join(target, FINDERS), { force: true });
    renameSync(hidden, target);
  } catch (e) {
    clear();
    if (o.signal?.aborted) throw new Error('The clone was stopped. Nothing of it is left.');
    throw new Error(`${repository} could not be cloned: ${(e as Error).message}`);
  }
}
