// What the owner wrote on a task and never sent: Claude never sees it once the task is done, so
// marking it done asks first (the task's page), or leaves it unticked (the card in a chat).
import type { TaskDetail } from '../../server/domain/types.ts';

/** How much there is, and that in words; null when there is nothing. */
export function unsentOf(d: Pick<TaskDetail, 'task' | 'tests' | 'comments' | 'reply_images'>): { count: number; words: string } | null {
  const latest = Math.max(0, ...d.tests.map((s) => s.round));
  // Failures, skips, notes and screenshots. A step that went well says nothing that is missed.
  const steps =
    d.task.status === 'needs_review'
      ? d.tests.filter(
          (s) =>
            s.round === latest &&
            !s.sent_message_id &&
            (s.result?.outcome === 'fail' || s.result?.outcome === 'skip' || !!s.result?.note.trim() || d.reply_images.some((i) => i.step_id === s.id)),
        ).length
      : 0;
  const comments = d.comments.filter((c) => !c.sent_message_id).length;
  if (!steps && !comments) return null;
  const words = [
    steps ? `${steps} step${steps === 1 ? ' has' : 's have'} results you haven't sent (failures, skips, notes or screenshots)` : '',
    comments ? `${steps ? 'you have ' : 'You have '}${comments} comment${comments === 1 ? '' : 's'} you haven't sent` : '',
  ].filter(Boolean);
  return { count: steps + comments, words: words.join(', and ') };
}

/** What becomes of it when the task is marked done. */
export const unseen = (count: number): string => `Claude won't see ${count === 1 ? 'it' : 'them'}`;
