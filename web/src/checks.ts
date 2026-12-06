// "Ask Claude to check": whether a request is still waiting for Claude's answer.
import type { Status } from '../../server/domain/types.ts';

/**
 * The user's check request that Claude hasn't answered: the latest message, while the task is in
 * review. Not one that a reopening dropped (the user had marked the task done without waiting).
 */
export function pendingCheck<M extends { id: number; kind: string }>(d: {
  task: { status: Status };
  messages: M[];
  checks: { message_id: number }[];
  dropped_checks: number[];
}): M | null {
  const last = d.messages.at(-1);
  if (d.task.status !== 'needs_review' || !last || (last.kind !== 'check' && last.kind !== 'check_done')) return null;
  if (d.dropped_checks.includes(last.id)) return null;
  return d.checks.some((c) => c.message_id === last.id) ? null : last;
}
