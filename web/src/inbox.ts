// The home page: every task that needs the user, from every project.
import type { Priority, Status } from '../../server/domain/types.ts';
import { byPriority } from './priority.ts';

const RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

export interface InboxGroup<T> {
  project: string;
  tasks: T[];
}

/**
 * One group per project. Inside a group: high priority first, then newest, as in the lists.
 * The project holding the most urgent task comes first, then by name.
 */
export function inboxGroups<T extends { id: number; project: string; priority: Priority }>(tasks: T[]): InboxGroup<T>[] {
  const byProject = new Map<string, T[]>();
  for (const t of tasks) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
  return [...byProject]
    .map(([project, list]) => ({ project, tasks: list.sort(byPriority) }))
    .sort((a, b) => RANK[a.tasks[0].priority] - RANK[b.tasks[0].priority] || a.project.localeCompare(b.project));
}

export function inboxHeading(count: number): string {
  if (count === 0) return 'Nothing needs you';
  return `${count} task${count === 1 ? ' needs' : 's need'} you`;
}

/** What the task wants from the user, in a few words. */
export function askOf(t: { status: Status; revision_count: number; test_step_count: number }): string {
  if (t.status === 'waiting_for_me') return t.revision_count > 1 ? `Read plan revision ${t.revision_count}` : 'Read the plan';
  if (t.test_step_count > 0) return `Test ${t.test_step_count} step${t.test_step_count === 1 ? '' : 's'}`;
  return 'Review the work';
}

/**
 * For the task page, once nothing else in its project needs the user: what does in the others.
 * Null when nothing does, or the projects aren't known yet.
 */
export function elsewhereLine(project: string, projects: { name: string; needs_you: number }[] | null): string | null {
  const others = (projects ?? []).filter((p) => p.name !== project && p.needs_you > 0);
  const total = others.reduce((n, p) => n + p.needs_you, 0);
  if (!total) return null;
  return `${total} task${total === 1 ? ' needs' : 's need'} you in ${others.length === 1 ? others[0].name : 'other projects'}`;
}
