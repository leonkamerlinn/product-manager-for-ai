// The builds a runner's agents handed in, on the task page: who built, who reviewed, what was sent back.
import { useState } from 'react';
import { api } from '../api.ts';
import { reviewWord, rounds, timelineOf, type Row } from '../handIns.ts';
import { useProjectInfo } from '../projects.ts';
import { PrLink } from './Git.tsx';
import { Markdown, when } from './Markdown.tsx';
import type { ReviewProblem, TaskDetail } from '../../../server/domain/types.ts';

/** A button for something the server does, with what it says when it refuses. */
function Act({ label, busyLabel, what }: { label: string; busyLabel: string; what: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function act() {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" className="button small" disabled={busy} onClick={() => void act()}>
        {busy ? busyLabel : label}
      </button>
      {error && <p className="error">{error}</p>}
    </>
  );
}

function Problems({ problems, label }: { problems: ReviewProblem[]; label: string }) {
  if (!problems.length) return null;
  return (
    <details className="review-problems">
      <summary>{label}</summary>
      <ol>
        {problems.map((p, i) => (
          <li key={i}>
            <code>
              {p.file}
              {p.line ? `:${p.line}` : ''}
            </code>
            <Markdown>{p.what}</Markdown>
            <div className="review-fix">
              <span className="muted small">What to do</span>
              <Markdown>{p.fix}</Markdown>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Line({ row, detail: d }: { row: Row; detail: TaskDetail }) {
  const ready = row.key === 'ready';
  return (
    <li className={`hand-in hand-in-${row.tone}`}>
      <span className="hand-in-what">{row.what}</span>
      <span className="hand-in-who">{row.who}</span>
      <span className="hand-in-said">
        {row.said}
        {ready && d.git?.pr_url && <PrLink url={d.git.pr_url} />}
      </span>
      <span className="hand-in-at muted small">{row.at && when(row.at)}</span>
      {(row.text || row.problems.length > 0 || row.again) && (
        <div className="hand-in-more">
          {row.text && <Markdown>{row.text}</Markdown>}
          <Problems problems={row.problems} label="Show the problems" />
          {row.again && <Act label="Try again" busyLabel="Trying…" what={() => api.deliverAgain(d.task.id)} />}
        </div>
      )}
    </li>
  );
}

/** Every build and every review, oldest first. The ones from earlier plans are folded away. */
export function HandIns({ detail: d }: { detail: TaskDetail }) {
  const runner = useProjectInfo(d.project.name)?.runner;
  if (!d.hand_ins.length) return null;
  const all = rounds(d.hand_ins);
  const [now, before] = [all.at(-1)!, all.slice(0, -1).flat()];
  const rows = (hand_ins: TaskDetail['hand_ins']) => timelineOf({ ...d, hand_ins }, !runner || runner.connected).map((row) => <Line key={row.key} row={row} detail={d} />);
  return (
    <section className="block">
      <h2>Building and review</h2>
      {before.length > 0 && (
        <details className="hand-ins-before">
          <summary>From earlier plans</summary>
          <ul className="hand-ins">{rows(before).slice(0, -1)}</ul>
        </details>
      )}
      <ul className="hand-ins">{rows(now)}</ul>
    </section>
  );
}

/** Above the test steps: whether somebody else than the builder looked at it, and what they want the owner to know. */
export function ReviewWord({ detail }: { detail: TaskDetail }) {
  const word = reviewWord(detail);
  if (!word) return null;
  return (
    <section className={`block review-word review-word-${word.tone}`}>
      <h2>{word.title}</h2>
      {word.text && <Markdown>{word.text}</Markdown>}
      <Problems problems={word.problems} label="Show what it found" />
    </section>
  );
}

/** The build is finished, and the owner does not want to wait for its review. */
export const ShowNow = ({ taskId }: { taskId: number }) => <Act label="Show it to me now" busyLabel="One moment…" what={() => api.showNow(taskId)} />;
