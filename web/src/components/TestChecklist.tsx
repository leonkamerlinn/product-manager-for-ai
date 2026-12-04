import { useRef, useState } from 'react';
import { api } from '../api.ts';
import { Markdown } from './Markdown.tsx';
import { ImageStrip } from './ImageStrip.tsx';
import type { ReplyImage, TaskDetail, TestOutcome, TestResult, TestStep } from '../../../server/domain/types.ts';
import { SectionHelper } from './HelperPanel.tsx';

type Step = TestStep & { result: TestResult | null };
interface Draft {
  outcome: TestOutcome | null;
  note: string;
}

const OUTCOMES: { value: TestOutcome; label: string }[] = [
  { value: 'pass', label: '✓ Works' },
  { value: 'fail', label: "✗ Doesn't work" },
  { value: 'skip', label: 'Skip' },
];
const RESULT_LABEL: Record<TestOutcome, string> = { pass: 'Works', fail: "Doesn't work", skip: 'Skipped' };

/** The steps of the latest round while the user hasn't sent it. */
export function currentSteps(detail: TaskDetail): Step[] {
  const latest = Math.max(0, ...detail.tests.map((s) => s.round));
  return detail.tests.filter((s) => s.round === latest && s.sent_message_id === null);
}

/** Local result drafts: an outcome saves at once, a note shortly after you stop typing. Saves go out in order. */
export function useResultDrafts() {
  const [local, setLocal] = useState<Record<number, Draft>>({});
  const [error, setError] = useState<string | null>(null);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const pending = useRef(new Map<number, Draft>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  function save(stepId: number) {
    const d = pending.current.get(stepId);
    if (!d) return;
    pending.current.delete(stepId);
    queue.current = queue.current
      .then(() => api.saveResult(stepId, d.outcome, d.note))
      .then(() => setError(null))
      .catch((e: Error) => setError(e.message));
  }

  function change(stepId: number, next: Draft, delay: number) {
    setLocal((prev) => ({ ...prev, [stepId]: next }));
    pending.current.set(stepId, next);
    clearTimeout(timers.current.get(stepId));
    timers.current.set(
      stepId,
      setTimeout(() => save(stepId), delay),
    );
  }

  async function flush() {
    for (const [id, t] of timers.current) {
      clearTimeout(t);
      save(id);
    }
    timers.current.clear();
    await queue.current;
  }

  return { local, change, flush, error };
}

type Drafts = ReturnType<typeof useResultDrafts>;

function StepCard({ step, draft, editable, images, onChange }: {
  step: Step;
  draft: Draft;
  editable: boolean;
  images: ReplyImage[];
  onChange: (next: Draft, delay: number) => void;
}) {
  // Once open, the note box stays open, even if you clear it.
  const [noteOpen, setNoteOpen] = useState(() => !!draft.note);
  const { outcome, note } = draft;
  const showNote = noteOpen || outcome === 'fail' || !!note;

  return (
    <li className={outcome ? `step step-${outcome}` : 'step'}>
      <div className="step-head">
        <span className="q-num">{step.idx}</span>
        <div className="step-text">
          <Markdown>{step.action}</Markdown>
          <div className="step-expect">
            <span className="muted small">You should see</span>
            <Markdown>{step.expected}</Markdown>
          </div>
        </div>
      </div>

      {editable ? (
        <div className="outcomes" role="group" aria-label={`Step ${step.idx}`}>
          {OUTCOMES.map((o) => (
            <button
              key={o.value}
              type="button"
              className={outcome === o.value ? `outcome outcome-${o.value} on` : `outcome outcome-${o.value}`}
              aria-pressed={outcome === o.value}
              onClick={() => onChange({ outcome: outcome === o.value ? null : o.value, note }, 0)}
            >
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <p className={outcome ? `step-result result-${outcome}` : 'step-result muted'}>{outcome ? RESULT_LABEL[outcome] : 'Not tested'}</p>
      )}

      {editable && showNote && (
        <textarea
          rows={2}
          value={note}
          aria-label={`Note for step ${step.idx}`}
          placeholder={outcome === 'fail' ? 'What happened instead?' : 'Note (optional)'}
          onFocus={() => setNoteOpen(true)}
          onChange={(e) => onChange({ outcome, note: e.target.value }, 500)}
        />
      )}
      {!editable && note.trim() && <p className="step-note">{note}</p>}

      <div className="step-tools">
        {editable && !showNote && (
          <button type="button" className="linkish small" onClick={() => setNoteOpen(true)}>
            Add a note
          </button>
        )}
        <ImageStrip
          images={images}
          editable={editable}
          onAdd={async (files) => {
            for (const f of files) await api.uploadStepImage(step.id, f);
          }}
        />
      </div>
    </li>
  );
}

/** Claude's step-by-step checks: the current round to mark, and earlier rounds read-only. */
export function TestChecklist({ detail, drafts }: { detail: TaskDetail; drafts: Drafts }) {
  if (!detail.tests.length) return null;
  const current = currentSteps(detail);
  const editable = detail.task.status === 'needs_review' && current.length > 0;
  const saved = (s: Step): Draft => ({ outcome: s.result?.outcome ?? null, note: s.result?.note ?? '' });
  // Local drafts only on the round you can still edit; anything else shows what the server holds.
  const draftOf = (s: Step): Draft => (editable && current.includes(s) ? (drafts.local[s.id] ?? saved(s)) : saved(s));
  const imagesOf = (s: Step) => detail.reply_images.filter((i) => i.step_id === s.id);
  const earlier = detail.tests.filter((s) => !current.includes(s));
  const rounds = [...new Set(earlier.map((s) => s.round))].reverse();
  const checked = current.filter((s) => draftOf(s).outcome).length;

  const list = (steps: Step[], canEdit: boolean) => (
    <ol className="steps">
      {steps.map((s) => (
        <StepCard
          key={s.id}
          step={s}
          draft={draftOf(s)}
          editable={canEdit}
          images={imagesOf(s)}
          onChange={(next, delay) => drafts.change(s.id, next, delay)}
        />
      ))}
    </ol>
  );

  return (
    <section className="block checklist" aria-label="Test steps">
      {current.length > 0 && (
        <>
          <div className="plan-head">
            <h2>Test it</h2>
            <span className="muted small">
              Round {current[0].round} · {checked} of {current.length} checked
            </span>
          </div>
          {editable && (
            <p className="muted small">Mark what happened at each step. Results save as drafts; Claude sees them only when you send them.</p>
          )}
          {list(current, editable)}
          {drafts.error && <p className="error">{drafts.error}</p>}
        </>
      )}
      {rounds.length > 0 && (
        <details className="earlier-rounds" open={current.length === 0}>
          <summary>{current.length ? 'Earlier test rounds' : 'Test rounds'}</summary>
          {rounds.map((r) => (
            <div key={r}>
              <h3>Round {r}</h3>
              {list(
                earlier.filter((s) => s.round === r),
                false,
              )}
            </div>
          ))}
        </details>
      )}
      <SectionHelper taskId={detail.task.id} section="tests" beforeAsk={drafts.flush} />
    </section>
  );
}
