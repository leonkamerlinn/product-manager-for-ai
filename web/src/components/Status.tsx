import { PRIORITIES, type NextStep, type Priority, type Runtime, type Status } from '../../../server/domain/types.ts';
import { holdLabel, startsWhen, type RowHold } from '../hold.ts';
import { runTag } from '../runnerLine.ts';
import { statusInfo } from '../status.ts';

/** See statusInfo. */
export function StatusBadge({ status, released, testing, checking, part }: { status: Status; released: boolean; testing?: boolean; checking?: boolean; part?: NextStep | null }) {
  const s = statusInfo(status, released, testing, checking, part);
  return <span className={`status tone-${s.tone}`}>{s.label}</span>;
}

export function ByClaudeTag() {
  return (
    <span className="by-claude" title="Claude filed this task">
      by Claude
    </span>
  );
}

/** An agent that the runner started is working on the task right now. */
export function RunTag({ runtime }: { runtime: Runtime | null | undefined }) {
  const label = runTag(runtime ?? null);
  if (!label) return null;
  return (
    <span className="run-tag" title="The runner started an agent for this task, and it is working on it now.">
      {label}
    </span>
  );
}

/** On a task's row: Claude added a note that you haven't seen on the task's page yet. */
export function NoteMark() {
  return (
    <span className="note-mark" title="Claude added a note to this task. Open the task to read it.">
      Note
    </span>
  );
}

/** Claude won't start building the task yet: until a day, or until other tasks are done. */
export function HoldTag({ hold }: { hold: RowHold }) {
  return (
    <span className="hold-tag" title={`Claude starts building it ${startsWhen(hold)}. Until then it still plans it.`}>
      On hold {holdLabel(hold)}
    </span>
  );
}

export function KindTag({ kind }: { kind: 'issue' | 'feature' }) {
  return <span className={`kind kind-${kind}`}>{kind === 'issue' ? 'Issue' : 'Feature'}</span>;
}

const PRIORITY_LABEL: Record<Priority, string> = { high: 'High', normal: 'Normal', low: 'Low' };

/** High or Low; Normal shows nothing, so lists stay quiet. */
export function PriorityTag({ priority }: { priority: Priority }) {
  if (priority === 'normal') return null;
  return (
    <span className={`prio prio-${priority}`} title={`${PRIORITY_LABEL[priority]} priority`}>
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

/** High / Normal / Low. Claude takes higher priority first within each stage of its work. */
export function PriorityPicker({ value, onChange, disabled }: { value: Priority; onChange: (p: Priority) => void; disabled?: boolean }) {
  return (
    <div className="segmented prio-picker" role="radiogroup" aria-label="Priority">
      {PRIORITIES.map((p) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          className={value === p ? 'on' : ''}
          disabled={disabled}
          onClick={() => onChange(p)}
        >
          {PRIORITY_LABEL[p]}
        </button>
      ))}
    </div>
  );
}
