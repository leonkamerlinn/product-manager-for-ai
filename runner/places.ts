// Where each project's folder is on this Mac, and its repository on GitHub (`places.json` in the
// runner's home). The settings forget a project that is taken out, and a folder that is gone says
// nothing: with this note the project can be added again, found again or cloned again.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandHome, type RunnerConfig } from './config.ts';
import { fetchUrl, nameOnGitHub, repoIsThere } from './worktree.ts';

export interface Place {
  path: string;
  /** `owner/name`; null when its remote is not on GitHub, or it has none. */
  github: string | null;
}

const fileOf = (home: string) => join(home, 'places.json');

/** By project. A file that is missing or broken reads as none. */
export function readPlaces(home: string): Record<string, Place> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fileOf(home), 'utf8'));
  } catch {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, Partial<Place> | null>).flatMap(([name, p]) => (typeof p?.path === 'string' ? [[name, { path: p.path, github: typeof p.github === 'string' ? p.github : null }]] : [])),
  );
}

/** Written whole and moved into place. */
function write(home: string, places: Record<string, Place>): void {
  const aside = `${fileOf(home)}.${process.pid}`;
  writeFileSync(aside, `${JSON.stringify(places, null, 2)}\n`, { mode: 0o600 });
  renameSync(aside, fileOf(home));
}

export function notePlace(home: string, project: string, place: Place): void {
  const places = readPlaces(home);
  const was = places[project];
  if (was?.path === place.path && was.github === place.github) return;
  write(home, { ...places, [project]: place });
}

export function forgetPlace(home: string, project: string): void {
  const { [project]: gone, ...rest } = readPlaces(home);
  if (gone) write(home, rest);
}

/** Notes every project whose repository is there. One that is gone keeps the note it has. */
export async function lookAtPlaces(home: string, config: RunnerConfig): Promise<void> {
  for (const [project, repo] of Object.entries(config.repos)) {
    const path = expandHome(repo.path);
    if (repoIsThere(path)) notePlace(home, project, { path, github: nameOnGitHub((await fetchUrl(path)) ?? '') });
  }
}
