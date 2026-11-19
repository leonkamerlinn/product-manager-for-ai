import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import type { Comment } from '../../../server/domain/types.ts';

/** Draft comments. They go out with your next reply, and stay editable until then. */
export function Comments({ taskId, comments, label }: { taskId: number; comments: Comment[]; label: string }) {
  const drafts = comments.filter((c) => !c.sent_message_id);
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      await api.addComment(taskId, text);
      setText('');
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function save(id: number) {
    try {
      await api.updateComment(id, editText);
      setEditing(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="comments">
      <h2>{label}</h2>
      {drafts.length > 0 && (
        <ul className="draft-comments">
          {drafts.map((c) =>
            editing === c.id ? (
              <li key={c.id}>
                <textarea value={editText} rows={3} onChange={(e) => setEditText(e.target.value)} aria-label="Edit comment" />
                <div className="row-actions">
                  <button type="button" className="button small" onClick={() => save(c.id)}>
                    Save
                  </button>
                  <button type="button" className="linkish" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </li>
            ) : (
              <li key={c.id}>
                <p>{c.body}</p>
                <div className="row-actions">
                  <button
                    type="button"
                    className="linkish"
                    onClick={() => {
                      setEditing(c.id);
                      setEditText(c.body);
                    }}
                  >
                    Edit
                  </button>
                  <button type="button" className="linkish" onClick={() => api.deleteComment(c.id).catch((e: Error) => setError(e.message))}>
                    Delete
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
      <form onSubmit={add}>
        <textarea
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          placeholder="What should change, or what you disagree with"
          aria-label="New comment"
        />
        <button type="submit" className="button small" disabled={!text.trim()}>
          Add comment
        </button>
      </form>
      <p className="muted small">Comments are drafts until you send your reply.</p>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
