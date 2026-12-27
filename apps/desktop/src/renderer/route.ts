// Where the window is, after the `#`. The web's pages use the same addresses for theirs.
import { useEffect, useState } from 'react';
import type { Kind } from '../../../../server/domain/types.ts';
import type { Place } from '../shared/bridge.ts';

export type Route =
  | { page: 'new'; project: string | null }
  | { page: 'chat'; id: number }
  | { page: 'task'; id: number }
  | { page: 'edit'; id: number }
  | { page: 'project'; project: string }
  | { page: 'new-task'; project: string; kind: Kind }
  /** `clones`: a project that Plan desk has, to be cloned from a repository that is chosen there. */
  | { page: 'new-project'; from: 'here' | 'github'; clones: string | null }
  | { page: 'settings' }
  | { page: 'runs'; task: number | null; name: string | null }
  /** Pages that only the web app has. */
  | { page: 'browser'; hash: string };

export const to = {
  newChat: (project?: string) => (project ? `#/new/${encodeURIComponent(project)}` : '#/new'),
  chat: (id: number) => `#/c/${id}`,
  task: (id: number) => `#/t/${id}`,
  project: (project: string) => `#/p/${encodeURIComponent(project)}`,
  settings: '#/settings',
  newProject: '#/new-project',
  fromGitHub: (project?: string) => (project ? `#/new-project/github/${encodeURIComponent(project)}` : '#/new-project/github'),
  runs: '#/runs',
  run: (task: number, name: string) => `#/runs/${task}/${name}`,
};

export function parse(hash: string): Route {
  let parts: string[];
  try {
    parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  } catch {
    parts = [];
  }
  const [first, second, third, fourth] = parts;
  const id = Number(second);
  if (first === 'c' && id > 0) return { page: 'chat', id };
  if (first === 't' && id > 0) return { page: third === 'edit' ? 'edit' : 'task', id };
  if (first === 'p' && second) return third === 'new' ? { page: 'new-task', project: second, kind: fourth === 'feature' ? 'feature' : 'issue' } : { page: 'project', project: second };
  if (first === 'settings') return { page: 'settings' };
  if (first === 'new-project') return second === 'github' ? { page: 'new-project', from: 'github', clones: third || null } : { page: 'new-project', from: 'here', clones: null };
  if (first === 'runs') return { page: 'runs', task: id > 0 ? id : null, name: third ?? null };
  if (first === 'problems') return { page: 'browser', hash };
  return { page: 'new', project: first === 'new' ? (second ?? null) : null };
}

/** The code that belongs beside a page; null while that is not known. `task`: the one last read; `project`: the one last looked at; `looking`: the worktree that is looked at instead of a project's own folder. */
export function placeOf(route: Route, known: { chats: { id: number; project: string }[]; task: { id: number; project: string } | null; project: string | null; looking?: Record<string, string> }): Place | null {
  if (route.page === 'chat') {
    const chat = known.chats.find((c) => c.id === route.id);
    return chat ? { project: chat.project, chat: chat.id } : null;
  }
  if (route.page === 'task' || route.page === 'edit') return known.task?.id === route.id ? { project: known.task.project, task: route.id } : null;
  const project = ('project' in route ? route.project : null) ?? known.project;
  if (!project) return null;
  return known.looking && Object.hasOwn(known.looking, project) ? { project, tree: known.looking[project] } : { project };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const changed = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  return route;
}
