import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { href } from '../App.tsx';
import { afterCapture, capturedLine, captureKind, captureTitle } from '../capture.ts';
import { CaptureInfo } from './Explanations.tsx';
import type { Kind } from '../../../server/domain/types.ts';

interface Props {
  project: string;
  /** The kind the list is filtered to; a new task takes it unless another is picked. */
  filterKind: 'all' | Kind;
  onAdded: () => void;
}

/** One line on the list: type a title, press Enter, and it is a draft. The full form is still there for more. */
export function QuickCapture({ project, filterKind, onAdded }: Props) {
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const kind = captureKind(filterKind, picked);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const title = captureTitle(text);
    if (!title || busy) return;
    setBusy(true);
    setError(null);
    try {
      const task = await api.createTask({ project, kind, title, body: '', released: false, tags: [], priority: 'normal' });
      // What was typed while it saved stays; only the line that was sent goes.
      setText((now) => afterCapture(text, now));
      setAdded(task.id);
      onAdded();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="capture" onSubmit={submit}>
      <div className="capture-row">
        <select className="capture-kind" aria-label="Kind of the new task" value={kind} onChange={(e) => setPicked(e.target.value as Kind)}>
          <option value="issue">Issue</option>
          <option value="feature">Feature</option>
        </select>
        {/* Never disabled: the cursor stays in it for the next line. */}
        <input
          className="capture-title"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a task…"
          aria-label="Title of a new task"
          enterKeyHint="done"
          autoComplete="off"
        />
        <button type="submit" className="button" disabled={busy || !captureTitle(text)}>
          Add
        </button>
        <CaptureInfo />
      </div>
      {error && <p className="error">{error}</p>}
      {added !== null && !error && (
        <p className="muted small capture-added" role="status">
          {capturedLine(added)} <a href={href.task(added)}>Open it</a> to add details.
        </p>
      )}
    </form>
  );
}
