// Where the pages go: the addresses of the app's screens, all after the `#`. Apart from App.tsx, so
// that the desktop app can show the same pages in a window of its own.
import type { Kind } from '../../server/domain/types.ts';

export const href = {
  /** The inbox: what needs the user, in every project. */
  home: '#/',
  project: (p: string) => `#/p/${encodeURIComponent(p)}`,
  newTask: (p: string, kind: Kind) => `#/p/${encodeURIComponent(p)}/new/${kind}`,
  task: (id: number) => `#/t/${id}`,
  edit: (id: number) => `#/t/${id}/edit`,
  problems: '#/problems',
};

export function go(to: string) {
  window.location.hash = to;
}

const LAST_PROJECT = 'pm.lastProject';

export function rememberProject(p: string) {
  try {
    localStorage.setItem(LAST_PROJECT, p);
  } catch {
    // storage unavailable; not important
  }
}

export function lastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}
