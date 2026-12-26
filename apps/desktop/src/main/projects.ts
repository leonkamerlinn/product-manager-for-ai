// The projects of Plan desk that are not on this Mac, where they were or would go, and the clones
// that are under way.
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expandHome, type RunnerConfig } from '../../../../runner/config.ts';
import { readPlaces } from '../../../../runner/places.ts';
import { copiesOf, repoIsThere } from '../../../../runner/worktree.ts';
import type { Away } from '../shared/bridge.ts';

/** The folder most of the projects are in, for the next one. */
export function usualFolder(config: RunnerConfig): string {
  const counts = new Map<string, number>();
  for (const { path } of Object.values(config.repos)) {
    const parent = dirname(expandHome(path));
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? homedir();
}

/** Projects in the settings whose folder is not there. */
export const missingOf = (config: RunnerConfig): string[] => Object.entries(config.repos).flatMap(([name, repo]) => (repoIsThere(expandHome(repo.path)) ? [] : [name]));

/** Why a project is not on this Mac; null when it is. */
export function awayOf(home: string, config: RunnerConfig, project: string): Away | null {
  const noted = readPlaces(home)[project];
  const github = noted?.github ?? null;
  if (Object.hasOwn(config.repos, project)) {
    const path = expandHome(config.repos[project].path);
    return repoIsThere(path) ? null : { why: 'gone', path, github };
  }
  // Plan desk takes any words for a name. On the disk it is one folder's, and leads nowhere else.
  const usual = join(usualFolder(config), basename(copiesOf(home, project)));
  const taken = new Set(Object.values(config.repos).map((r) => expandHome(r.path)));
  const there = [noted?.path, usual].find((path) => path !== undefined && !taken.has(path) && repoIsThere(path));
  return there === undefined ? { why: 'elsewhere', path: usual, github } : { why: 'removed', path: there, github };
}

export interface Clones {
  /** Clones, and gives the project's name. `project` is null for one that Plan desk does not have. */
  start(o: { repository: string; target: string; project: string | null }): Promise<string>;
  /** Those under way. */
  now(): string[];
  stop(project: string): void;
  /** Done when nothing of them is left. */
  stopAll(): Promise<void>;
}

export function cloner(o: { ask: (args: string[], o: { signal: AbortSignal }) => Promise<{ project: string }>; onChange: () => void }): Clones {
  const all = new Map<string, { stop: AbortController; done: Promise<unknown> }>();
  return {
    start({ repository, target, project }) {
      const name = project ?? basename(target);
      if (all.has(name)) throw new Error(`${name} is being cloned already.`);
      const stop = new AbortController();
      const cloned = o.ask(['clone', repository, target, ...(project === null ? [] : ['--project', project])], { signal: stop.signal }).then((said) => said.project);
      const over = () => {
        all.delete(name);
        o.onChange();
      };
      all.set(name, { stop, done: cloned.then(over, over) });
      o.onChange();
      return cloned;
    },
    now: () => [...all.keys()],
    stop: (project) => all.get(project)?.stop.abort(),
    async stopAll() {
      for (const { stop } of all.values()) stop.abort();
      await Promise.all([...all.values()].map((c) => c.done));
    },
  };
}
