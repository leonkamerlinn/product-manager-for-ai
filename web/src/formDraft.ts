// What is being written on the new-task form, kept in the browser so a reload, a closed tab or a
// wrong click doesn't lose it. One draft per project. Images are not kept.
import { PRIORITIES, TAGS, type Kind, type Priority, type Tag } from '../../server/domain/types.ts';

export interface FormDraft {
  kind: Kind;
  title: string;
  body: string;
  tags: Tag[];
  priority: Priority;
}

export function draftKey(project: string): string {
  return `pm.newTask.${project}`;
}

/** Reads a stored draft. Null when it isn't one, or when neither a title nor a description was written. */
export function parseDraft(raw: string | null): FormDraft | null {
  let stored: unknown = null;
  try {
    stored = raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof stored !== 'object' || stored === null) return null;
  const { kind, title, body, tags, priority } = stored as Record<string, unknown>;
  if (kind !== 'issue' && kind !== 'feature') return null;
  if (typeof title !== 'string' || typeof body !== 'string') return null;
  if (!Array.isArray(tags) || !tags.every((t) => TAGS.includes(t as Tag))) return null;
  if (!PRIORITIES.includes(priority as Priority)) return null;
  if (!title.trim() && !body.trim()) return null;
  return { kind, title, body, tags: tags as Tag[], priority: priority as Priority };
}

export function loadDraft(project: string): FormDraft | null {
  try {
    return parseDraft(localStorage.getItem(draftKey(project)));
  } catch {
    return null;
  }
}

/** Keeps the draft, or forgets it when nothing is written. */
export function saveDraft(project: string, draft: FormDraft): void {
  try {
    if (draft.title.trim() || draft.body.trim()) localStorage.setItem(draftKey(project), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(project));
  } catch {
    // storage unavailable or full: the form works as before, without the safety net
  }
}

export function clearDraft(project: string): void {
  try {
    localStorage.removeItem(draftKey(project));
  } catch {
    // nothing was kept
  }
}

/** The form after "add another": the words are cleared; the kind, tags and priority usually repeat. */
export function nextBlank(written: FormDraft): FormDraft {
  return { ...written, title: '', body: '' };
}

/** What the form says about the task it just saved, when it stays open for the next one. */
export function savedLine(id: number, sent: boolean): string {
  return sent ? `Sent #${id} to Claude.` : `Saved #${id} as a draft.`;
}
