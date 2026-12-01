import type { Status } from '../../../server/domain/types.ts';

interface StatusInfo {
  label: string;
  tone: 'quiet' | 'claude' | 'you' | 'go' | 'done';
}

export function statusInfo(status: Status, released: boolean, testing = false): StatusInfo {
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
      return { label: testing ? 'Ready to test' : 'Needs review', tone: 'you' };
    case 'done':
      return { label: 'Done', tone: 'done' };
    case 'closed':
      return { label: 'Closed', tone: 'done' };
  }
}

/** `testing`: the task has test steps waiting for the user. */
export function StatusBadge({ status, released, testing }: { status: Status; released: boolean; testing?: boolean }) {
  const s = statusInfo(status, released, testing);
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
