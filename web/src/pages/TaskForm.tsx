import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, fileUrl } from '../api.ts';
import { go, href } from '../App.tsx';
import { TagPicker, toggleTag } from '../components/Tags.tsx';
import { PriorityPicker } from '../components/Status.tsx';
import { AddAnotherInfo, PriorityInfo, SaveInfo } from '../components/Explanations.tsx';
import { draftState, type DraftState } from '../draftState.ts';
import type { Attachment, Kind, Priority, Tag } from '../../../server/domain/types.ts';
import { usePageTitle } from '../title.ts';
import { clearDraft, loadDraft, nextBlank, saveDraft, savedLine, type FormDraft } from '../formDraft.ts';

const ACCEPTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

interface Props {
  project?: string;
  kind?: Kind;
  taskId?: number;
}

/** Create a task, or edit a draft before Claude claims it. */
export function TaskForm(props: Props) {
  const editing = props.taskId !== undefined;
  const [project, setProject] = useState(props.project ?? '');
  // A new task that was left half-written (a reload, a closed tab, a wrong click) comes back.
  const [restored] = useState(() => (editing || !props.project ? null : loadDraft(props.project)));
  const [showRestored, setShowRestored] = useState(!!restored);
  const [kind, setKind] = useState<Kind>(restored?.kind ?? props.kind ?? 'issue');
  const [title, setTitle] = useState(restored?.title ?? '');
  const [body, setBody] = useState(restored?.body ?? '');
  const [tags, setTags] = useState<Tag[]>(restored?.tags ?? []);
  const [priority, setPriority] = useState<Priority>(restored?.priority ?? 'normal');
  const [existing, setExisting] = useState<Attachment[]>([]);
  const [files, setFiles] = useState<{ file: File; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  // What the draft being edited is to Claude. A new task is mine until it is sent.
  const [draft, setDraft] = useState<DraftState>('mine');
  // "Add another": the form stays open after a save, for the next task of a batch.
  const [another, setAnother] = useState(false);
  const [added, setAdded] = useState<{ id: number; sent: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  usePageTitle(editing ? 'Edit draft' : 'New task');

  // Keep what is written: shortly after each change, and at once when the page or the form goes away.
  const latest = useRef<FormDraft>({ kind, title, body, tags, priority });
  latest.current = { kind, title, body, tags, priority };
  const saved = useRef(false);
  const keep = useRef(() => {});
  keep.current = () => {
    if (!editing && !saved.current && project) saveDraft(project, latest.current);
  };
  useEffect(() => {
    const timer = setTimeout(() => keep.current(), 400);
    return () => clearTimeout(timer);
  }, [kind, title, body, tags, priority]);
  useEffect(() => {
    const now = () => keep.current();
    window.addEventListener('pagehide', now);
    return () => {
      window.removeEventListener('pagehide', now);
      now();
    };
  }, []);

  function discard() {
    setKind(props.kind ?? 'issue');
    setTitle('');
    setBody('');
    setTags([]);
    setPriority('normal');
    setShowRestored(false);
    if (project) clearDraft(project);
  }

  useEffect(() => {
    if (!editing) return;
    api.task(props.taskId!).then((d) => {
      setProject(d.project.name);
      setKind(d.task.kind);
      setTitle(d.task.title);
      setBody(d.task.body);
      setTags(d.tags);
      setPriority(d.priority);
      setExisting(d.attachments);
      setDraft(draftState(d.task, d.by_claude));
    });
  }, [editing, props.taskId]);

  function addFiles(list: Iterable<File>) {
    const picked = [...list].filter((f) => ACCEPTED.includes(f.type));
    const rejected = [...list].length - picked.length;
    setError(rejected ? 'Only PNG, JPEG, GIF and WebP images can be attached.' : null);
    setFiles((prev) => [...prev, ...picked.map((file) => ({ file, url: URL.createObjectURL(file) }))]);
  }

  // Paste screenshots anywhere on the page.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (images.length) {
        e.preventDefault();
        addFiles(images);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  async function submit(e: FormEvent, release: boolean) {
    e.preventDefault();
    if (!title.trim()) {
      setError('Give the task a title.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Upload images before releasing, so Claude never sees a half-finished task.
      const id = editing
        ? (await api.updateTask(props.taskId!, { title, body, kind })).id
        : (await api.createTask({ project, kind, title, body, released: false, tags, priority })).id;
      if (editing) {
        await api.setTags(id, tags);
        await api.setPriority(id, priority);
      }
      for (const f of files) await api.upload(id, f.file);
      if (release) await api.release(id, true);
      if (!editing && project) clearDraft(project);
      if (another && !editing) {
        // Stay for the next one: the words go, the rest is kept.
        const blank = nextBlank(latest.current);
        setTitle(blank.title);
        setBody(blank.body);
        for (const f of files) URL.revokeObjectURL(f.url);
        setFiles([]);
        setShowRestored(false);
        setAdded({ id, sent: release });
        setBusy(false);
        titleRef.current?.focus();
        return;
      }
      // Saved: nothing left to restore.
      saved.current = true;
      go(href.task(id));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function removeExisting(a: Attachment) {
    await api.deleteAttachment(a.id);
    setExisting((prev) => prev.filter((x) => x.id !== a.id));
  }

  return (
    <form
      className="task-form"
      onSubmit={(e) => submit(e, false)}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <a className="back" href={editing ? href.task(props.taskId!) : href.project(project)}>
        {editing ? 'Back to task' : project}
      </a>
      <h1>{editing ? 'Edit draft' : kind === 'issue' ? 'New issue' : 'New feature'}</h1>
      {added && (
        <p className="notice saved" role="status">
          {savedLine(added.id, added.sent)} <a href={href.task(added.id)}>Open it</a>
        </p>
      )}
      {showRestored && (
        <p className="notice restored" role="status">
          Restored what you were writing.{' '}
          <button type="button" className="linkish" onClick={discard}>
            Discard
          </button>
        </p>
      )}

      <div className="segmented" role="radiogroup" aria-label="Kind">
        {(['issue', 'feature'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
            {k === 'issue' ? 'Issue: a small fix' : 'Feature: bigger work'}
          </button>
        ))}
      </div>

      <label className="field">
        <span>Title</span>
        <input ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Login button does nothing on Safari" autoFocus />
      </label>

      <label className="field">
        <span>Description</span>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={9}
          placeholder="What you saw, what you expected, and anything Claude should know. Markdown works."
        />
      </label>

      <div className="field">
        <span>Priority</span>
        {/* The icon after the picker: its explanation opens under it, clear of the picker. */}
        <div className="with-info">
          <PriorityPicker value={priority} onChange={setPriority} />
          <PriorityInfo />
        </div>
      </div>

      <div className="field">
        <span>Tags</span>
        <TagPicker value={tags} onToggle={(t) => setTags((prev) => toggleTag(prev, t))} />
      </div>

      <div className={dragging ? 'dropzone over' : 'dropzone'}>
        <p>
          Screenshots: paste, drop here, or{' '}
          <button type="button" className="linkish" onClick={() => inputRef.current?.click()}>
            choose files
          </button>
          .
        </p>
        <input ref={inputRef} type="file" accept={ACCEPTED.join(',')} multiple hidden onChange={(e) => e.target.files && addFiles(e.target.files)} />
        {(existing.length > 0 || files.length > 0) && (
          <ul className="thumbs">
            {existing.map((a) => (
              <li key={`e${a.id}`}>
                <img src={fileUrl(a.id)} alt={a.filename} />
                <button type="button" onClick={() => removeExisting(a)} aria-label={`Remove ${a.filename}`}>
                  Remove
                </button>
              </li>
            ))}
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
      </div>

      {error && <p className="error">{error}</p>}

      <div className="form-actions">
        <button type="button" className="button primary" disabled={busy} onClick={(e) => submit(e, true)}>
          Save and send to Claude
        </button>
        <span className="with-info">
          <button type="submit" className="button" disabled={busy}>
            Save as draft
          </button>
          <SaveInfo draft={draft} />
        </span>
        {!editing && (
          <span className="with-info">
            <label className="check-allow add-another">
              <input type="checkbox" checked={another} disabled={busy} onChange={(e) => setAnother(e.target.checked)} />
              Add another after saving
            </label>
            <AddAnotherInfo />
          </span>
        )}
      </div>
      <p className="muted small">
        {draft === 'queued'
          ? "This task is in Claude's queue, and saving keeps it there. To take it out, use Hold back on its page."
          : draft === 'claude'
            ? "Claude filed this draft and can read it, including your changes and images. It won't work on it until you send it."
            : "Drafts stay private until you send them. Claude can't see them."}
      </p>
    </form>
  );
}
