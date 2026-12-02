import type { Status } from '../../../server/domain/types.ts';

interface StatusInfo {
  label: string;
  tone: 'quiet' | 'claude' | 'you' | 'go' | 'done';
}

export function statusInfo(status: Status, released: boolean, testing = false, checking = false): StatusInfo {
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
      return { label: 'In progress', tone: 'go' };
    case 'needs_review':
      if (checking) return { label: 'Claude is checking', tone: 'claude' };
      return { label: testing ? 'Ready to test' : 'Needs review', tone: 'you' };
    case 'done':
      return { label: 'Done', tone: 'done' };
    case 'closed':
      return { label: 'Closed', tone: 'done' };
  }
}

/** `testing`: the task has test steps waiting for the user. `checking`: Claude is checking the user's results. */
export function StatusBadge({ status, released, testing, checking }: { status: Status; released: boolean; testing?: boolean; checking?: boolean }) {
  const s = statusInfo(status, released, testing, checking);
  return <span className={`status tone-${s.tone}`}>{s.label}</span>;
}

export function ByClaudeTag() {
  return (
    <span className="by-claude" title="Claude filed this task">
      by Claude
    </span>
  );
}

export function KindTag({ kind }: { kind: 'issue' | 'feature' }) {
  return <span className={`kind kind-${kind}`}>{kind === 'issue' ? 'Issue' : 'Feature'}</span>;
}
