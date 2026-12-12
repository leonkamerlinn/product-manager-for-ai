// The tool servers the runner has seen each account's runs load (`servers.json` in its home):
// what the settings window offers when an account's runs are limited to some of them. A run
// limited to a list reports only what it loaded, so a name once seen is kept.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const fileOf = (home: string) => join(home, 'servers.json');

/** By account, every name seen, sorted. A file that is missing or broken reads as none. */
export function serversSeen(home: string): Record<string, string[]> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fileOf(home), 'utf8'));
  } catch {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const seen: Record<string, string[]> = {};
  for (const [profile, names] of Object.entries(raw)) {
    if (Array.isArray(names)) seen[profile] = [...new Set(names.filter((n): n is string => typeof n === 'string' && n !== ''))].sort();
  }
  return seen;
}

/** Adds the names a run of `profile` loaded. Written whole and moved into place. */
export function noteServers(home: string, profile: string, names: string[]): void {
  const seen = serversSeen(home);
  const merged = [...new Set([...(seen[profile] ?? []), ...names.filter(Boolean)])].sort();
  if (seen[profile] && merged.length === seen[profile].length) return;
  seen[profile] = merged;
  const aside = `${fileOf(home)}.${process.pid}`;
  writeFileSync(aside, `${JSON.stringify(seen, null, 2)}\n`);
  renameSync(aside, fileOf(home));
}
