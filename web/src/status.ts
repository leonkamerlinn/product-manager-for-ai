import type { NextStep, Status } from '../../server/domain/types.ts';

export interface StatusInfo {
  label: string;
  tone: 'quiet' | 'claude' | 'you' | 'go' | 'done';
}

/** What a build that was handed in waits for, in a word. */
const PART: Record<Exclude<NextStep, 'over'>, string> = {
  verify: 'Being checked',
  review: 'In review',
  fix: 'Being fixed',
  finish: 'Being finished',
  deliver: 'Going to GitHub',
};

/**
 * `testing`: the task has test steps waiting for the user. `checking`: Claude is checking the user's
 * results. `part`: what a build waits for, null while it is being built; left out where it is not known.
 */
export function statusInfo(status: Status, released: boolean, testing = false, checking = false, part?: NextStep | null): StatusInfo {
  switch (status) {
    case 'draft':
      return released ? { label: 'Queued', tone: 'claude' } : { label: 'Draft', tone: 'quiet' };
    case 'planning':
      return { label: 'Claude is planning', tone: 'claude' };
    case 'waiting_for_me':
      return { label: 'Waiting for you', tone: 'you' };
    case 'plan_accepted':
      return { label: 'Plan accepted', tone: 'go' };
    case 'in_progress':
      return { label: part === undefined ? 'In progress' : part && part !== 'over' ? PART[part] : 'Building', tone: 'go' };
    case 'needs_review':
      if (checking) return { label: 'Claude is checking', tone: 'claude' };
      return { label: testing ? 'Ready to test' : 'Needs review', tone: 'you' };
    case 'done':
      return { label: 'Done', tone: 'done' };
    case 'closed':
      return { label: 'Closed', tone: 'done' };
  }
}
