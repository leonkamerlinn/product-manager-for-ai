// The folder a chat, a task or a project works in. The page names one of these; where it is on this
// Mac is worked out here, from the runner's own settings, so a page can ask for no other folder.
import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { expandHome, type RunnerConfig } from '../../../../runner/config.ts';
import { chatWorktreePath, copiesOf, worktreePath } from '../../../../runner/worktree.ts';
import type { Place } from '../shared/bridge.ts';
import { real, treesOf } from './trees.ts';

export interface Folder {
  /** What it is: the project's own folder when the copy asked for is not there. */
  place: Place;
  path: string;
  /** The project's own folder. */
  repo: string;
}

const isId = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;

/**
 * What a worktree of a project's repository is, by where it is: a folder that is an agent's copy, or
 * another project's own, is that and nothing else, however it was come to. Null when it is no worktree.
 */
export function placeAt(home: string, config: RunnerConfig, project: string, at: string): Place | null {
  const path = real(at);
  if (!path) return null;
  const { root, trees } = treesOf(expandHome(config.repos[project].path));
  if (path === root) return { project };
  const copy = /^(chat|task)-([1-9]\d*)$/.exec(basename(path));
  for (const other of Object.keys(config.repos)) {
    if (copy && real(copiesOf(home, other)) === dirname(path)) return { project: other, [copy[1]]: Number(copy[2]) };
    if (real(expandHome(config.repos[other].path)) === path) return { project: other };
  }
  const tree = trees.find((t) => t.path === path);
  return tree ? { project, tree: tree.name } : null;
}

/** Null for a project the runner does not serve. */
export function folderOf(home: string, config: RunnerConfig, asked: Place): Folder | null {
  const { project, chat, task, tree } = asked;
  if (!Object.hasOwn(config.repos, project)) return null;
  if ((chat !== undefined && !isId(chat)) || (task !== undefined && !isId(task)) || (tree !== undefined && typeof tree !== 'string')) return null;
  const repo = expandHome(config.repos[project].path);
  if (chat !== undefined) {
    const path = chatWorktreePath(home, project, chat);
    if (existsSync(path)) return { place: { project, chat }, path, repo };
  } else if (task !== undefined) {
    const path = worktreePath(home, project, task);
    if (existsSync(path)) return { place: { project, task }, path, repo };
  } else if (tree !== undefined) {
    const path = treesOf(repo).trees.find((t) => t.name === tree)?.path;
    const place = path === undefined ? null : placeAt(home, config, project, path);
    if (path && place) return place.tree === undefined ? folderOf(home, config, place) : { place, path, repo };
  }
  return { place: { project }, path: repo, repo };
}
