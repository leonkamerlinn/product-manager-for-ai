// Short texts about what waits for the user. The home page, the notifications and the pushes share them.
import type { Status } from './types.ts';

/** What the task wants from the user, in a few words. */
export function askOf(t: { status: Status; revision_count: number; test_step_count: number }): string {
  if (t.status === 'waiting_for_me') return t.revision_count > 1 ? `Read plan revision ${t.revision_count}` : 'Read the plan';
  if (t.test_step_count > 0) return `Test ${t.test_step_count} step${t.test_step_count === 1 ? '' : 's'}`;
  return 'Review the work';
}

/** "1 task needs you in shop." or "3 tasks need you: 2 in shop, 1 in blog." */
export function needsYouText(projects: { name: string; needs_you: number }[]): string {
  const waiting = projects.filter((p) => p.needs_you > 0);
  const total = waiting.reduce((n, p) => n + p.needs_you, 0);
  const head = `${total} task${total === 1 ? ' needs' : 's need'} you`;
  if (waiting.length <= 1) return `${head}${waiting.length ? ` in ${waiting[0].name}` : ''}.`;
  return `${head}: ${waiting.map((p) => `${p.needs_you} in ${p.name}`).join(', ')}.`;
}
