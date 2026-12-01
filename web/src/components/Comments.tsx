import { useRef, useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { ACCEPTED_IMAGES, ImageStrip } from './ImageStrip.tsx';
import type { Comment, ReplyImage } from '../../../server/domain/types.ts';

interface Props {
  taskId: number;
  comments: Comment[];
  /** The task's screenshots; each comment shows its own. */
  images: ReplyImage[];
  label: string;
}

/** Draft comments, with screenshots. They go out with your next reply, and stay editable until then. */
export function Comments({ taskId, comments, images, label }: Props) {
  const drafts = comments.filter((c) => !c.sent_message_id);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ file: File; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function pick(list: FileList) {
    const all = [...list];
    const ok = all.filter((f) => ACCEPTED_IMAGES.includes(f.type));
    setError(ok.length < all.length ? 'Only PNG, JPEG, GIF and WebP images can be added.' : null);
    setFiles((prev) => [...prev, ...ok.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
    if (inputRef.current) inputRef.current.value = '';
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      // The comment exists first, then its screenshots attach to it.
      const c = await api.addComment(taskId, text);
      for (const f of files) await api.uploadCommentImage(c.id, f.file);
      setText('');
      setFiles([]);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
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
          {drafts.map((c) => (
            <li key={c.id}>
              {editing === c.id ? (
                <>
                  <textarea value={editText} rows={3} onChange={(e) => setEditText(e.target.value)} aria-label="Edit comment" />
                  <div className="row-actions">
                    <button type="button" className="button small" onClick={() => save(c.id)}>
                      Save
                    </button>
                    <button type="button" className="linkish" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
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
                </>
              )}
              <ImageStrip
                images={images.filter((i) => i.comment_id === c.id)}
                editable
                onAdd={async (picked) => {
                  for (const f of picked) await api.uploadCommentImage(c.id, f);
                }}
              />
            </li>
          ))}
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
        {files.length > 0 && (
          <ul className="thumbs">
            {files.map((f, i) => (
              <li key={f.url}>
                <img src={f.url} alt={f.file.name} />
                <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} aria-label={`Remove ${f.file.name}`}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="row-actions">
          <button type="submit" className="button small" disabled={busy || !text.trim()}>
            {busy ? 'Adding…' : 'Add comment'}
          </button>
          <button type="button" className="button small" disabled={busy} onClick={() => inputRef.current?.click()}>
            Add screenshot
          </button>
          <input ref={inputRef} type="file" accept={ACCEPTED_IMAGES.join(',')} multiple hidden onChange={(e) => e.target.files && pick(e.target.files)} />
        </div>
      </form>
      <p className="muted small">Comments and their screenshots are drafts until you send your reply.</p>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
