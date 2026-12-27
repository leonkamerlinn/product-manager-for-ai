// What the tests of a review on the Mac share.
import { sh } from './git.ts';
import { starts, until } from './runner.ts';
import type { world } from './world.ts';

export type World = Awaited<ReturnType<typeof world>>;
export const passed = { verdict: { ok: true, note: 'Look at the empty list too.', problems: [] } };
export const back = (what: string) => ({ verdict: { ok: false, note: '', problems: [{ file: 'a.txt', line: 1, what, fix: 'Put it right.' }] } });

export async function toBuild(w: World, title: string): Promise<number> {
  const id = await w.newTask(title);
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  return id;
}
export const inReview = (w: World, id: number) => until(async () => ((d) => (d.task.status === 'needs_review' ? d : null))(await w.detail(id)), `task #${id} to come to the owner`, 30_000);
export const there = (w: World, branch: string) => sh(w.remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
export const isReview = (s: { args: string[] }) => s.args.includes('--json-schema');
/** What the stand-in was started for, in order. */
export const kinds = (w: World) => starts(w.record).map((s) => (isReview(s) ? 'review' : /^Step: (Your work came back|Finish this task)/m.test(s.args[1]) ? (/came back/.test(s.args[1]) ? 'fix' : 'finish') : 'work'));
