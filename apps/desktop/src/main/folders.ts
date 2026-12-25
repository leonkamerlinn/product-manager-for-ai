// The folder a chat, a task or a project works in. The page names one of these; where it is on this
// Mac is worked out here, from the runner's own settings, so a page can ask for no other folder.
import { existsSync } from 'node:fs';
import { expandHome, type RunnerConfig } from '../../../../runner/config.ts';
import { chatWorktreePath, worktreePath } from '../../../../runner/worktree.ts';
import type { Place } from '../shared/bridge.ts';

export interface Folder {
  /** What it is: the project's own folder when the copy asked for is not there. */
  place: Place;
  path: string;
  /** The project's own folder. */
  repo: string;
}

const isId = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;

/** Null for a project the runner does not serve. */
export function folderOf(home: string, config: RunnerConfig, asked: Place): Folder | null {
  const { project, chat, task } = asked;
  if (!Object.hasOwn(config.repos, project)) return null;
  if ((chat !== undefined && !isId(chat)) || (task !== undefined && !isId(task))) return null;
  const repo = expandHome(config.repos[project].path);
  if (chat !== undefined) {
    const path = chatWorktreePath(home, project, chat);
    if (existsSync(path)) return { place: { project, chat }, path, repo };
  } else if (task !== undefined) {
    const path = worktreePath(home, project, task);
    if (existsSync(path)) return { place: { project, task }, path, repo };
  }
  return { place: { project }, path: repo, repo };
}
