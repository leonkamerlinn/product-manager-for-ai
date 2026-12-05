import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.ts';
import { hiddenComments, leftAfterAdd, type Removed } from '../commentDraft.ts';
import { ACCEPTED_IMAGES, checkImages, ImageStrip } from './ImageStrip.tsx';
import type { Comment, ReplyImage } from '../../../server/domain/types.ts';

/** How long "Comment deleted. Undo" stays before the comment is deleted for good. */
const UNDO_MS = 6000;

export interface CommentDraft {
  /** What is typed in the box, not yet a comment. */
  text: string;
  setText: (text: string) => void;
  /** Screenshots picked for the comment being typed. */
  files: { file: File; url: string }[];
  pick: (list: FileList) => void;
  removeFile: (index: number) => void;
  busy: boolean;
  error: string | null;
  /** Makes the typed text a draft comment. Problems show in `error`. */
  add: () => Promise<void>;
  /**
   * Before a preview or a send: deletes what the user deleted, then adds what is typed.
   * Rejects when either fails, so nothing is previewed without it.
   */
  flush: () => Promise<void>;
  /** Comments the user deleted: not shown, and not part of the reply. */
  hidden: ReadonlySet<number>;
  /** Of those, the ones that can still be brought back. */
  undoable: ReadonlySet<number>;
  remove: (id: number) => void;
  undo: (id: number) => void;
}

const without = (id: number) => (map: Removed) => {
  const next = new Map(map);
  next.delete(id);
  return next;
};

/**
 * The comment being written and the comments being deleted, kept by the page: the reply needs
 * both. Typed text goes out with the reply without pressing Add first, and a deleted comment
 * can be brought back for a few seconds.
 */
export function useCommentDraft(taskId: number, comments: Comment[]): CommentDraft {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<{ file: File; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed>(new Map());
  const { hidden, undoable } = hiddenComments(comments, removed);
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  // What an add started now would send: state as of the last render.
  const typed = useRef({ text, files });
  typed.current = { text, files };
  const adding = useRef<Promise<void> | null>(null);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const deleting = useRef(new Set<Promise<void>>());

  function pick(list: FileList) {
    const { ok, problem } = checkImages([...list]);
    setError(problem);
    setFiles((prev) => [...prev, ...ok.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
  }

  /** One add at a time: a second call while one runs gets the same result, not a second comment. */
  function addTyped(): Promise<void> {
    if (adding.current) return adding.current;
    const { text: body, files: picked } = typed.current;
    if (!body.trim()) return Promise.resolve();
    const run = (async () => {
      setBusy(true);
      let created = false;
      try {
        // The comment exists first, then its screenshots attach to it. The form clears as soon as the
        // comment exists, so a failed upload can't lead to a second copy of it.
        const c = await api.addComment(taskId, body);
        created = true;
        // Not just '': the box stays editable while the comment is on its way.
        setText((now) => leftAfterAdd(now, body));
        setFiles([]);
        setError(null);
        for (const f of picked) await api.uploadCommentImage(c.id, f.file);
      } catch (err) {
        const why = (err as Error).message;
        const message = created ? `The comment was added, but a screenshot failed: ${why} Add it again under the comment.` : why;
        setError(message);
        throw new Error(created ? message : `Your comment wasn't added: ${why}`);
      } finally {
        setBusy(false);
        adding.current = null;
      }
    })();
    adding.current = run;
    return run;
  }

  /** Deletes on the server. The comment stays hidden; a failure shows it again. */
  function commit(id: number, keepalive = false): Promise<void> {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setRemoved((map) => {
      const entry = map.get(id);
      return entry ? new Map(map).set(id, { ...entry, undo: false }) : map;
    });
    const p: Promise<void> = api
      .deleteComment(id, { keepalive })
      .catch((e: Error) => {
        if (e instanceof ApiError && e.status === 404) return; // already gone
        setRemoved(without(id));
        setError(`The comment wasn't deleted: ${e.message}`);
        throw new Error(`Your deleted comment is still there: ${e.message}`);
      })
      .finally(() => deleting.current.delete(p));
    deleting.current.add(p);
    return p;
  }

  function remove(id: number) {
    const comment = commentsRef.current.find((c) => c.id === id);
    if (!comment) return;
    setError(null);
    setRemoved((map) => new Map(map).set(id, { at: comment.created_at, undo: true }));
    timers.current.set(
      id,
      setTimeout(() => void commit(id).catch(() => {}), UNDO_MS),
    );
  }

  function undo(id: number) {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setRemoved(without(id));
  }

  async function flush() {
    for (const id of [...timers.current.keys()]) void commit(id).catch(() => {});
    // Every delete, also one whose time ran out a moment ago.
    await Promise.all(deleting.current);
    await addTyped();
  }

  // Leaving the page (or closing the tab) is the end of the undo time.
  useEffect(() => {
    const commitAll = () => {
      for (const id of [...timers.current.keys()]) void commit(id, true).catch(() => {});
    };
    window.addEventListener('pagehide', commitAll);
    return () => {
      window.removeEventListener('pagehide', commitAll);
      commitAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    text,
    setText,
    files,
    pick,
    removeFile: (index) => setFiles((prev) => prev.filter((_, i) => i !== index)),
    busy,
    error,
    add: () => addTyped().catch(() => {}),
    flush,
    hidden,
    undoable,
    remove,
    undo,
  };
}

interface Props {
  draft: CommentDraft;
  comments: Comment[];
  /** The task's screenshots; each comment shows its own. */
  images: ReplyImage[];
  label: string;
  placeholder?: string;
  /** The button that adds a draft, e.g. "Add to message". */
  addLabel?: string;
  /** The line under the form. */
  footer?: string;
}

/** Draft comments, with screenshots. They go out with your next reply, and stay editable until then. */
export function Comments({
  draft,
  comments,
  images,
  label,
  placeholder = 'What should change, or what you disagree with',
  addLabel = 'Add comment',
  footer = 'Comments and their screenshots are drafts until you send your reply.',
}: Props) {
  // A deleted comment keeps its place while it can be brought back, then goes.
  const drafts = comments.filter((c) => !c.sent_message_id && (!draft.hidden.has(c.id) || draft.undoable.has(c.id)));
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const error = editError ?? draft.error;

  async function save(id: number) {
    try {
      await api.updateComment(id, editText);
      setEditing(null);
      setEditError(null);
    } catch (err) {
      setEditError((err as Error).message);
    }
  }

  return (
    <section className="comments">
      <h2>{label}</h2>
      {drafts.length > 0 && (
        <ul className="draft-comments">
          {drafts.map((c) =>
            draft.undoable.has(c.id) ? (
              <li key={c.id} className="comment-deleted" role="status">
                <span className="muted">Comment deleted.</span>
                {/* Focus moves here from the Delete button that is gone. */}
                <button type="button" className="linkish" autoFocus onClick={() => draft.undo(c.id)}>
                  Undo
                </button>
              </li>
            ) : (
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
                      <button type="button" className="linkish" onClick={() => draft.remove(c.id)}>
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
            ),
          )}
        </ul>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void draft.add();
        }}
      >
        <textarea
          id="comment-box"
          value={draft.text}
          rows={3}
          onChange={(e) => draft.setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void draft.add();
            }
          }}
          placeholder={placeholder}
          aria-label="New comment"
        />
        {draft.files.length > 0 && (
          <ul className="thumbs">
            {draft.files.map((f, i) => (
              <li key={f.url}>
                <img src={f.url} alt={f.file.name} />
                <button type="button" onClick={() => draft.removeFile(i)} aria-label={`Remove ${f.file.name}`}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="row-actions">
          <button type="submit" className="button small" disabled={draft.busy || !draft.text.trim()}>
            {draft.busy ? 'Adding…' : addLabel}
          </button>
          <button type="button" className="button small" disabled={draft.busy} onClick={() => inputRef.current?.click()}>
            Add screenshot
          </button>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_IMAGES.join(',')}
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) draft.pick(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </form>
      <p className="muted small">{footer}</p>
      {error && <p className="error">{error}</p>}
    </section>
  );
}
