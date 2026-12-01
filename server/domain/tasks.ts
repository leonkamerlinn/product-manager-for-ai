// The single source of truth for task state. Both the REST API (UI) and the MCP
// server (Claude) call these functions, so every guard applies to both.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  hashText,
  nextStepFor,
  renderBrief,
  renderClaudeView,
  renderMessage,
  type QA,
} from './render.ts';
import type {
  ActionItem,
  Answer,
  Attachment,
  ClaudeView,
  Comment,
  GitContext,
  GitField,
  GitInput,
  Kind,
  Message,
  MessageKind,
  Progress,
  Project,
  Question,
  QuestionInput,
  Revision,
  RevisionDetail,
  Status,
  Tag,
  Task,
  TaskDetail,
} from './types.ts';
import { GIT_FIELDS, TAGS } from './types.ts';

export type ErrorCode = 'not_found' | 'invalid_state' | 'invalid_input' | 'conflict';

export class DomainError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'DomainError';
  }
}

export interface ChangeEvent {
  taskId: number | null;
  projectId: number;
}

export const IMAGE_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export interface TaskSummary extends Task {
  project: string;
  tags: Tag[];
  revision_count: number;
  attachment_count: number;
  unread_by_claude: number;
  branch: string | null;
  pr_url: string | null;
  /** 1 when Claude filed the task with create_task. */
  by_claude: number;
}

export interface ProjectSummary extends Project {
  task_count: number;
  needs_you: number;
}

export interface Preview {
  kind: MessageKind;
  body: string;
  hash: string;
  blockers: string[];
}

const now = () => new Date().toISOString();

// Branch names: no whitespace, control characters or ~^:?*[\ and no leading "-" (git check-ref-format, loosely).
const BRANCH_RE = /^(?!-)[^\s\x00-\x1f\x7f~^:?*[\\]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const SHA_RE = /^[0-9a-f]{7,64}$/;

function gitField(field: GitField, v: string): string {
  switch (field) {
    case 'branch':
      if (v.length > 250 || !BRANCH_RE.test(v)) {
        throw new DomainError('invalid_input', 'branch must be a git branch name: no spaces or control characters, at most 250 characters.');
      }
      return v;
    case 'worktree_path':
      if (v.length > 1024 || CONTROL_RE.test(v)) {
        throw new DomainError('invalid_input', 'worktree_path must be a single-line path of at most 1024 characters.');
      }
      return v;
    case 'pr_url': {
      // The UI renders it as a link, so only plain http(s) URLs get in.
      let url: URL | null = null;
      try {
        url = new URL(v);
      } catch {
        // reported below
      }
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || v.length > 2048) {
        throw new DomainError('invalid_input', 'pr_url must be a full http(s) URL without credentials, at most 2048 characters.');
      }
      return url.href;
    }
    case 'commit_sha': {
      const sha = v.toLowerCase();
      if (!SHA_RE.test(sha)) throw new DomainError('invalid_input', 'commit_sha must be a hex commit SHA of 7 to 64 characters.');
      return sha;
    }
  }
}

/** Validates the Git fields Claude passed. Missing and blank fields are left out (they keep their stored value). */
export function normalizeGit(input: GitInput | undefined): GitInput {
  const out: GitInput = {};
  for (const field of GIT_FIELDS) {
    const raw: unknown = input?.[field];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') throw new DomainError('invalid_input', `${field} must be a string.`);
    if (raw.trim()) out[field] = gitField(field, raw.trim());
  }
  return out;
}

/** Validates a list of tags: only known ones, duplicates dropped, returned in TAGS order. */
export function normalizeTags(raw: unknown): Tag[] {
  if (!Array.isArray(raw) || raw.some((t) => typeof t !== 'string' || !(TAGS as readonly string[]).includes(t))) {
    throw new DomainError('invalid_input', `Tags must be a list of: ${TAGS.join(', ')}.`);
  }
  return TAGS.filter((t) => raw.includes(t));
}

export function createDomain(db: DatabaseSync, opts: { uploadsDir: string }) {
  const uploadsDir = resolve(opts.uploadsDir);
  mkdirSync(uploadsDir, { recursive: true });
  const events = new EventEmitter();
  events.setMaxListeners(200);

  // ---------- small SQL helpers ----------
  const one = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).get(...p) as T | undefined;
  const all = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).all(...p) as unknown as T[];
  const run = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).run(...p);
  const insert = (sql: string, ...p: SQLInputValue[]) => Number(run(sql, ...p).lastInsertRowid);

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  function emit(task: Task | null, projectId?: number) {
    events.emit('change', { taskId: task?.id ?? null, projectId: task?.project_id ?? projectId } as ChangeEvent);
  }

  // ---------- reads ----------
  function getTask(id: number): Task {
    const t = one<Task>('SELECT * FROM tasks WHERE id = ?', id);
    if (!t) throw new DomainError('not_found', `Task ${id} not found.`);
    return t;
  }

  function getProject(name: string): Project {
    const p = one<Project>('SELECT * FROM projects WHERE name = ?', name);
    if (!p) throw new DomainError('not_found', `Project "${name}" not found. Call register_project first.`);
    return p;
  }

  function questionsOf(revisionId: number): (Question & { answer: Answer | null })[] {
    const rows = all<Question & { options: string | null }>(
      'SELECT * FROM questions WHERE revision_id = ? ORDER BY idx',
      revisionId,
    );
    return rows.map((q) => ({
      ...q,
      options: q.options ? (JSON.parse(q.options as unknown as string) as string[]) : [],
      answer: one<Answer>('SELECT * FROM answers WHERE question_id = ?', q.id) ?? null,
    }));
  }

  function revisionsOf(taskId: number): RevisionDetail[] {
    return all<Revision>('SELECT * FROM revisions WHERE task_id = ? ORDER BY number', taskId).map((r) => ({
      ...r,
      questions: questionsOf(r.id),
    }));
  }

  function unreadCount(taskId: number): number {
    return one<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND delivered_at IS NULL', taskId)!.n;
  }

  function gitOf(taskId: number): GitContext | null {
    const row = one<GitContext>(
      'SELECT branch, worktree_path, pr_url, commit_sha, updated_at FROM task_git WHERE task_id = ?',
      taskId,
    );
    return row ? { ...row } : null;
  }

  /** Stores the fields given (already validated); the others keep their value. */
  function saveGit(taskId: number, git: GitInput): void {
    if (!Object.keys(git).length) return;
    run(
      `INSERT INTO task_git (task_id, branch, worktree_path, pr_url, commit_sha, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         branch = COALESCE(excluded.branch, task_git.branch),
         worktree_path = COALESCE(excluded.worktree_path, task_git.worktree_path),
         pr_url = COALESCE(excluded.pr_url, task_git.pr_url),
         commit_sha = COALESCE(excluded.commit_sha, task_git.commit_sha),
         updated_at = excluded.updated_at`,
      taskId,
      git.branch ?? null,
      git.worktree_path ?? null,
      git.pr_url ?? null,
      git.commit_sha ?? null,
      now(),
    );
  }

  function getTaskDetail(id: number): TaskDetail {
    const task = getTask(id);
    return {
      task,
      project: one<Project>('SELECT * FROM projects WHERE id = ?', task.project_id)!,
      attachments: all<Attachment>('SELECT * FROM attachments WHERE task_id = ? ORDER BY id', id),
      revisions: revisionsOf(id),
      comments: all<Comment>('SELECT * FROM comments WHERE task_id = ? ORDER BY id', id),
      messages: all<Message>('SELECT * FROM messages WHERE task_id = ? ORDER BY id', id),
      progress: all<Progress>('SELECT * FROM progress WHERE task_id = ? ORDER BY id', id),
      git: gitOf(id),
      by_claude: filedByClaude(id),
      tags: tagsOf(id),
      closed: one<{ reason: string; closed_at: string }>('SELECT reason, closed_at FROM task_closed WHERE task_id = ?', id) ?? null,
    };
  }

  function tagsOf(taskId: number): Tag[] {
    const set = all<{ tag: string }>('SELECT tag FROM task_tags WHERE task_id = ?', taskId).map((r) => r.tag);
    return TAGS.filter((t) => set.includes(t));
  }

  function writeTags(taskId: number, tags: Tag[]): void {
    run('DELETE FROM task_tags WHERE task_id = ?', taskId);
    for (const tag of tags) run('INSERT INTO task_tags (task_id, tag) VALUES (?, ?)', taskId, tag);
  }

  function filedByClaude(taskId: number): boolean {
    return !!one<{ x: number }>('SELECT 1 AS x FROM tasks_by_claude WHERE task_id = ?', taskId);
  }

  function lastQuestionNumber(taskId: number): number {
    return (
      one<{ n: number | null }>(
        'SELECT MAX(q.idx) AS n FROM questions q JOIN revisions r ON q.revision_id = r.id WHERE r.task_id = ?',
        taskId,
      )!.n ?? 0
    );
  }

  /** `inView`: the text being built contains the user's messages, so they count as read. */
  function nextStep(task: Task, inView = false): string {
    const latest = one<{ n: number | null; c: number }>(
      'SELECT MAX(number) AS n, COUNT(*) AS c FROM revisions WHERE task_id = ?',
      task.id,
    )!;
    return nextStepFor({
      status: task.status,
      released: !!task.released,
      revisionCount: latest.c,
      latestRevisionNumber: latest.n,
      hasUnreadMessages: !inView && unreadCount(task.id) > 0,
      nextQuestionNumber: lastQuestionNumber(task.id) + 1,
    });
  }

  function attachmentPath(a: Attachment): string {
    return resolve(uploadsDir, a.stored_name);
  }

  function requireStatus(task: Task, allowed: Status[], why: string): void {
    if (!allowed.includes(task.status)) {
      throw new DomainError('invalid_state', `${why} (task ${task.id} is "${task.status}").`);
    }
  }

  function setStatus(task: Task, status: Status): void {
    run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', status, now(), task.id);
  }

  function requireText(value: string | undefined, field: string): string {
    const v = (value ?? '').trim();
    if (!v) throw new DomainError('invalid_input', `${field} must not be empty.`);
    return v;
  }

  // ---------- projects ----------
  function registerProject(name: string): Project {
    const n = requireText(name, 'Project name');
    if (n.length > 200) throw new DomainError('invalid_input', 'Project name is too long.');
    const existing = one<Project>('SELECT * FROM projects WHERE name = ?', n);
    if (existing) return existing;
    const id = insert('INSERT INTO projects (name, created_at) VALUES (?, ?)', n, now());
    const p = one<Project>('SELECT * FROM projects WHERE id = ?', id)!;
    emit(null, p.id);
    return p;
  }

  function listProjects(): ProjectSummary[] {
    return all<ProjectSummary>(`
      SELECT p.*,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN ('waiting_for_me', 'needs_review')) AS needs_you
      FROM projects p ORDER BY p.name`);
  }

  // ---------- user actions ----------
  function createTask(input: { project: string; kind: Kind; title: string; body?: string; released?: boolean; tags?: Tag[] }): Task {
    const project = getProject(input.project);
    if (input.kind !== 'issue' && input.kind !== 'feature') {
      throw new DomainError('invalid_input', 'Kind must be "issue" or "feature".');
    }
    const title = requireText(input.title, 'Title');
    // Validated before anything is written, so a bad tag files nothing.
    const tags = input.tags === undefined ? [] : normalizeTags(input.tags);
    const t = now();
    const id = insert(
      'INSERT INTO tasks (project_id, kind, title, body, status, released, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      project.id,
      input.kind,
      title,
      input.body ?? '',
      'draft',
      input.released ? 1 : 0,
      t,
      t,
    );
    writeTags(id, tags);
    const task = getTask(id);
    emit(task);
    return task;
  }

  /** Tags are labels only: they can change in any status and never change the flow. */
  function setTags(taskId: number, raw: unknown): Tag[] {
    const task = getTask(taskId);
    const tags = normalizeTags(raw);
    tx(() => writeTags(taskId, tags));
    emit(task);
    return tags;
  }

  function updateTask(id: number, patch: { title?: string; body?: string; kind?: Kind }): Task {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'The task can only be edited before Claude claims it; add a comment instead');
    if (patch.kind && patch.kind !== 'issue' && patch.kind !== 'feature') {
      throw new DomainError('invalid_input', 'Kind must be "issue" or "feature".');
    }
    const title = patch.title !== undefined ? requireText(patch.title, 'Title') : task.title;
    run(
      'UPDATE tasks SET title = ?, body = ?, kind = ?, updated_at = ? WHERE id = ?',
      title,
      patch.body ?? task.body,
      patch.kind ?? task.kind,
      now(),
      id,
    );
    const updated = getTask(id);
    emit(updated);
    return updated;
  }

  function setReleased(id: number, released: boolean): Task {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'Only drafts can be released or held back');
    run('UPDATE tasks SET released = ?, updated_at = ? WHERE id = ?', released ? 1 : 0, now(), id);
    const updated = getTask(id);
    emit(updated);
    return updated;
  }

  /** Sends every id that is still an unreleased draft; the rest (claimed or deleted meanwhile) are skipped. */
  function releaseMany(raw: unknown): number {
    if (!Array.isArray(raw) || raw.length > 1000 || raw.some((x) => !Number.isInteger(x) || (x as number) <= 0)) {
      throw new DomainError('invalid_input', 'ids must be a list of task ids.');
    }
    const ids = [...new Set(raw as number[])];
    const released = tx(() =>
      ids.flatMap((id) => {
        const r = run("UPDATE tasks SET released = 1, updated_at = ? WHERE id = ? AND status = 'draft' AND released = 0", now(), id);
        return Number(r.changes) === 1 ? [getTask(id)] : [];
      }),
    );
    for (const projectId of new Set(released.map((t) => t.project_id))) emit(null, projectId);
    return released.length;
  }

  /** "Won't do": any open task can be closed. Claude is refused from then on. */
  function closeTask(id: number, reason?: string): Task {
    const task = getTask(id);
    if (task.status === 'done' || task.status === 'closed') {
      throw new DomainError('invalid_state', `Task ${id} is already ${task.status}.`);
    }
    const why = String(reason ?? '').trim();
    if (why.length > 2000) throw new DomainError('invalid_input', 'The reason must be at most 2000 characters.');
    tx(() => {
      run('INSERT INTO task_closed (task_id, reason, closed_at) VALUES (?, ?, ?)', id, why, now());
      // A plan still waiting for the user's review no longer waits.
      run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'open'", id);
      setStatus(task, 'closed');
    });
    emit(task);
    return getTask(id);
  }

  function deleteTask(id: number): void {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'Only drafts can be deleted');
    const files = all<Attachment>('SELECT * FROM attachments WHERE task_id = ?', id);
    run('DELETE FROM tasks WHERE id = ?', id);
    for (const f of files) {
      try {
        unlinkSync(attachmentPath(f));
      } catch {
        // file already gone; nothing to clean up
      }
    }
    emit(task);
  }

  function addAttachment(taskId: number, file: { filename: string; mime: string; data: Buffer }): Attachment {
    const task = getTask(taskId);
    requireStatus(task, ['draft'], 'Images can only be added before Claude claims the task');
    const ext = IMAGE_TYPES[file.mime];
    if (!ext) throw new DomainError('invalid_input', 'Only PNG, JPEG, GIF and WebP images are supported.');
    if (file.data.length === 0) throw new DomainError('invalid_input', 'The image is empty.');
    if (file.data.length > MAX_IMAGE_BYTES) throw new DomainError('invalid_input', 'Images must be 10 MB or smaller.');
    const stored = `${randomUUID()}${ext}`;
    writeFileSync(resolve(uploadsDir, stored), file.data);
    const filename = (file.filename || `image${ext}`).replace(/[\r\n]/g, ' ').slice(0, 200);
    const id = insert(
      'INSERT INTO attachments (task_id, filename, stored_name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      taskId,
      filename,
      stored,
      file.mime,
      file.data.length,
      now(),
    );
    emit(task);
    return one<Attachment>('SELECT * FROM attachments WHERE id = ?', id)!;
  }

  function deleteAttachment(id: number): void {
    const a = one<Attachment>('SELECT * FROM attachments WHERE id = ?', id);
    if (!a) throw new DomainError('not_found', `Image ${id} not found.`);
    const task = getTask(a.task_id);
    requireStatus(task, ['draft'], 'Images can only be removed before Claude claims the task');
    run('DELETE FROM attachments WHERE id = ?', id);
    try {
      unlinkSync(attachmentPath(a));
    } catch {
      // already gone
    }
    emit(task);
  }

  function getAttachment(id: number): Attachment & { path: string } {
    const a = one<Attachment>('SELECT * FROM attachments WHERE id = ?', id);
    if (!a) throw new DomainError('not_found', `Image ${id} not found.`);
    return { ...a, path: attachmentPath(a) };
  }

  function saveAnswer(questionId: number, text: string): Answer | null {
    const q = one<Question>('SELECT * FROM questions WHERE id = ?', questionId);
    if (!q) throw new DomainError('not_found', `Question ${questionId} not found.`);
    const rev = one<Revision>('SELECT * FROM revisions WHERE id = ?', q.revision_id)!;
    const task = getTask(rev.task_id);
    const existing = one<Answer>('SELECT * FROM answers WHERE question_id = ?', questionId);
    if (rev.state !== 'open' || task.status !== 'waiting_for_me' || existing?.sent_message_id) {
      throw new DomainError('invalid_state', 'This answer was already sent and can no longer be changed.');
    }
    if (!text.trim()) {
      run('DELETE FROM answers WHERE question_id = ?', questionId);
      emit(task);
      return null;
    }
    run(
      `INSERT INTO answers (question_id, text, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(question_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      questionId,
      text,
      now(),
    );
    emit(task);
    return one<Answer>('SELECT * FROM answers WHERE question_id = ?', questionId)!;
  }

  function addComment(taskId: number, body: string): Comment {
    const task = getTask(taskId);
    requireStatus(task, ['waiting_for_me', 'needs_review'], 'Comments can be written while a plan or a result waits for your review');
    const text = requireText(body, 'Comment');
    const id = insert('INSERT INTO comments (task_id, body, created_at) VALUES (?, ?, ?)', taskId, text, now());
    emit(task);
    return one<Comment>('SELECT * FROM comments WHERE id = ?', id)!;
  }

  function draftComment(id: number): Comment {
    const c = one<Comment>('SELECT * FROM comments WHERE id = ?', id);
    if (!c) throw new DomainError('not_found', `Comment ${id} not found.`);
    if (c.sent_message_id) throw new DomainError('invalid_state', 'This comment was already sent and can no longer be changed.');
    return c;
  }

  function updateComment(id: number, body: string): Comment {
    const c = draftComment(id);
    run('UPDATE comments SET body = ? WHERE id = ?', requireText(body, 'Comment'), id);
    emit(getTask(c.task_id));
    return one<Comment>('SELECT * FROM comments WHERE id = ?', id)!;
  }

  function deleteComment(id: number): void {
    const c = draftComment(id);
    run('DELETE FROM comments WHERE id = ?', id);
    emit(getTask(c.task_id));
  }

  // ---------- the outbox: what goes back to Claude ----------
  interface Built extends Preview {
    task: Task;
    revision: RevisionDetail | undefined;
    commentIds: number[];
  }

  function build(taskId: number, kind: MessageKind): Built {
    const task = getTask(taskId);
    const revisions = revisionsOf(taskId);
    const latest = revisions.at(-1);
    const comments = all<Comment>('SELECT * FROM comments WHERE task_id = ? AND sent_message_id IS NULL ORDER BY id', taskId);
    const blockers: string[] = [];
    let qa: QA[] = [];
    let revision: RevisionDetail | undefined;

    if (kind === 'revise' || kind === 'accept') {
      revision = revisions.find((r) => r.state === 'open');
      if (task.status !== 'waiting_for_me' || !revision) {
        blockers.push('There is no plan waiting for your review.');
      } else {
        qa = revision.questions.map((q) => ({ idx: q.idx, text: q.text, answer: q.answer?.text.trim() ? q.answer.text : null }));
        if (kind === 'revise' && !comments.length && !qa.some((q) => q.answer)) {
          blockers.push('Add a comment or answer a question so Claude knows what to change.');
        }
        if (kind === 'accept') {
          const missing = qa.filter((q) => !q.answer).map((q) => `Q${q.idx}`);
          if (missing.length) blockers.push(`Answer every question before accepting (${missing.join(', ')} unanswered).`);
        }
      }
    } else {
      revision = latest;
      if (task.status !== 'needs_review') blockers.push('Changes can be requested once Claude submits its work for review.');
      else if (!comments.length) blockers.push('Add a comment describing what needs to change.');
    }

    const body = blockers.length && !revision
      ? ''
      : renderMessage(kind, { revisionNumber: revision?.number ?? null, qa, comments: comments.map((c) => c.body) });
    return { kind, body, hash: hashText(body), blockers, task, revision, commentIds: comments.map((c) => c.id) };
  }

  function previewMessage(taskId: number, kind: MessageKind): Preview {
    const { body, hash, blockers } = build(taskId, kind);
    return { kind, body, hash, blockers };
  }

  function sendMessage(taskId: number, kind: MessageKind, hash: string): Message {
    const b = build(taskId, kind);
    if (b.blockers.length) throw new DomainError('invalid_state', b.blockers.join(' '));
    if (b.hash !== hash) {
      throw new DomainError('conflict', 'The message changed since you previewed it. Review the updated text and send again.');
    }
    const message = tx(() => {
      const id = insert(
        'INSERT INTO messages (task_id, revision_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)',
        taskId,
        b.revision?.id ?? null,
        kind,
        b.body,
        now(),
      );
      for (const cid of b.commentIds) run('UPDATE comments SET sent_message_id = ? WHERE id = ?', id, cid);
      if (kind === 'revise' || kind === 'accept') {
        for (const q of b.revision!.questions) {
          if (q.answer?.text.trim()) run('UPDATE answers SET sent_message_id = ? WHERE question_id = ?', id, q.id);
        }
      }
      if (kind === 'revise') {
        run("UPDATE revisions SET state = 'changes_requested' WHERE id = ?", b.revision!.id);
        setStatus(b.task, 'planning');
      } else if (kind === 'accept') {
        run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'accepted'", taskId);
        run("UPDATE revisions SET state = 'accepted' WHERE id = ?", b.revision!.id);
        setStatus(b.task, 'plan_accepted');
      } else {
        setStatus(b.task, 'planning');
      }
      return one<Message>('SELECT * FROM messages WHERE id = ?', id)!;
    });
    emit(b.task);
    return message;
  }

  function markDone(taskId: number): Task {
    const task = getTask(taskId);
    requireStatus(task, ['needs_review'], 'A task can be marked done after Claude submits it for review');
    setStatus(task, 'done');
    emit(task);
    return getTask(taskId);
  }

  // ---------- views ----------
  function listTasks(project: string): TaskSummary[] {
    const p = getProject(project);
    const rows = all<Omit<TaskSummary, 'tags'> & { tags: string | null }>(
      `SELECT t.*, ? AS project,
        (SELECT COUNT(*) FROM revisions r WHERE r.task_id = t.id) AS revision_count,
        (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachment_count,
        (SELECT COUNT(*) FROM messages m WHERE m.task_id = t.id AND m.delivered_at IS NULL) AS unread_by_claude,
        g.branch AS branch, g.pr_url AS pr_url,
        EXISTS(SELECT 1 FROM tasks_by_claude c WHERE c.task_id = t.id) AS by_claude,
        (SELECT GROUP_CONCAT(tg.tag) FROM task_tags tg WHERE tg.task_id = t.id) AS tags
       FROM tasks t LEFT JOIN task_git g ON g.task_id = t.id
       WHERE t.project_id = ? ORDER BY t.id DESC`,
      p.name,
      p.id,
    );
    return rows.map((r) => {
      const set = r.tags ? r.tags.split(',') : [];
      return { ...r, tags: TAGS.filter((t) => set.includes(t)) };
    });
  }

  function claudeView(taskId: number): ClaudeView {
    const detail = getTaskDetail(taskId);
    const text = renderClaudeView(detail, attachmentPath, nextStep(detail.task, true));
    return {
      text,
      images: detail.attachments.map((a) => ({ filename: a.filename, mime: a.mime, path: attachmentPath(a) })),
    };
  }

  // ---------- Claude actions (MCP) ----------
  /**
   * Claude sees tasks the user sent at least once and the ones it filed itself, never the user's own
   * drafts. `released` stays 1 after a claim, so a task the user never sent is still hidden once closed.
   */
  function isVisibleToClaude(task: Task): boolean {
    return !!task.released || filedByClaude(task.id);
  }

  function visibleToClaude(task: Task): void {
    if (!isVisibleToClaude(task)) {
      throw new DomainError('invalid_state', `Task ${task.id} has not been released to Claude yet.`);
    }
  }

  /** Every Claude action that does work refuses a closed task with this. */
  function notClosed(task: Task): void {
    if (task.status !== 'closed') return;
    const reason = one<{ reason: string }>('SELECT reason FROM task_closed WHERE task_id = ?', task.id)?.reason;
    throw new DomainError(
      'invalid_state',
      `The user closed task ${task.id}${reason ? ` (${reason})` : ''}. Stop working on it and don't change anything for it.`,
    );
  }

  function claudeListTasks(project: string, status?: Status): ActionItem[] {
    const p = getProject(project);
    const rows = status
      ? all<Task>('SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY id', p.id, status)
      : all<Task>('SELECT * FROM tasks WHERE project_id = ? ORDER BY id', p.id);
    return rows
      .filter(isVisibleToClaude)
      .map((t) => ({ task_id: t.id, title: t.title, kind: t.kind, tags: tagsOf(t.id), status: t.status, next_step: nextStep(t) }));
  }

  function claudeGetTask(taskId: number): ClaudeView {
    const task = getTask(taskId);
    visibleToClaude(task);
    const view = claudeView(taskId);
    const marked = run('UPDATE messages SET delivered_at = ? WHERE task_id = ? AND delivered_at IS NULL', now(), taskId);
    if (Number(marked.changes) > 0) emit(task);
    return view;
  }

  /** Files a draft that waits for the user: Claude can read it but not claim it until the user sends it. */
  function claudeCreateTask(input: { project: string; kind: Kind; title: string; body?: string; tags?: Tag[] }): Task {
    return tx(() => {
      const task = createTask({ ...input, released: false });
      run('INSERT INTO tasks_by_claude (task_id, created_at) VALUES (?, ?)', task.id, now());
      return task;
    });
  }

  /** Claude labels a task it can see (never the user's own unsent drafts). */
  function claudeSetTags(taskId: number, raw: unknown): Tag[] {
    visibleToClaude(getTask(taskId));
    return setTags(taskId, raw);
  }

  function claimTask(taskId: number): Task {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'draft' && !task.released) {
      throw new DomainError('invalid_state', `Task ${task.id} has not been released to Claude yet.`);
    }
    const r = run(
      "UPDATE tasks SET status = 'planning', updated_at = ? WHERE id = ? AND status = 'draft' AND released = 1",
      now(),
      taskId,
    );
    if (Number(r.changes) !== 1) {
      throw new DomainError('invalid_state', `Task ${taskId} is not a queued draft (status "${task.status}"); it may already be claimed.`);
    }
    const updated = getTask(taskId);
    emit(updated);
    return updated;
  }

  function submitPlan(taskId: number, input: { plan: string; questions?: QuestionInput[]; changes?: string }): Revision {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'waiting_for_me') {
      throw new DomainError(
        'invalid_state',
        `Task ${taskId} has a plan waiting for the user. Do not change it; work on another task until the user replies.`,
      );
    }
    requireStatus(task, ['planning', 'plan_accepted', 'in_progress'], 'Plans can be submitted for claimed tasks only');
    if (unreadCount(taskId) > 0) {
      throw new DomainError('invalid_state', `The user sent feedback on task ${taskId} that you have not read. Call get_task first.`);
    }
    const plan = requireText(input.plan, 'Plan');
    const questions = (input.questions ?? []).map((q, i) => ({
      text: requireText(q.text, `Question ${i + 1}`),
      options: (q.options ?? []).map((o) => o.trim()).filter(Boolean),
      recommendation: q.recommendation?.trim() || null,
    }));
    const prev = one<{ n: number | null }>('SELECT MAX(number) AS n FROM revisions WHERE task_id = ?', taskId)!.n ?? 0;
    const changes = input.changes?.trim() || null;
    if (prev > 0 && !changes) {
      throw new DomainError('invalid_input', `Describe what changed since revision ${prev} in \`changes\`.`);
    }
    // Question numbers continue across revisions, so "Q3" always means one question.
    const firstIdx = lastQuestionNumber(taskId) + 1;
    const revision = tx(() => {
      run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'open'", taskId);
      const id = insert(
        'INSERT INTO revisions (task_id, number, plan, changes, state, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        taskId,
        prev + 1,
        plan,
        changes,
        'open',
        now(),
      );
      questions.forEach((q, i) =>
        insert(
          'INSERT INTO questions (revision_id, idx, text, options, recommendation) VALUES (?, ?, ?, ?, ?)',
          id,
          firstIdx + i,
          q.text,
          q.options.length ? JSON.stringify(q.options) : null,
          q.recommendation,
        ),
      );
      setStatus(task, 'waiting_for_me');
      return one<Revision>('SELECT * FROM revisions WHERE id = ?', id)!;
    });
    emit(task);
    return revision;
  }

  function startImplementation(taskId: number, git?: GitInput): string {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'waiting_for_me') {
      throw new DomainError('invalid_state', `The plan for task ${taskId} is waiting for the user's review and answers. You cannot start yet; work on another task.`);
    }
    requireStatus(task, ['plan_accepted', 'in_progress'], 'Implementation can only start after the user accepts the plan');
    const detail = getTaskDetail(taskId);
    const accepted = detail.revisions.filter((r) => r.state === 'accepted').at(-1);
    if (!accepted) throw new DomainError('invalid_state', `Task ${taskId} has no accepted plan.`);
    const unanswered = accepted.questions.filter((q) => !q.answer?.sent_message_id);
    if (unanswered.length) {
      throw new DomainError('invalid_state', `Accepted plan has unanswered questions (${unanswered.map((q) => `Q${q.idx}`).join(', ')}).`);
    }
    const acceptMessage = detail.messages.filter((m) => m.kind === 'accept' && m.revision_id === accepted.id).at(-1);
    const g = normalizeGit(git);
    tx(() => {
      saveGit(taskId, g);
      // The brief carries the acceptance message verbatim, so Claude has now read it.
      run('UPDATE messages SET delivered_at = ? WHERE task_id = ? AND delivered_at IS NULL', now(), taskId);
      if (task.status === 'plan_accepted') setStatus(task, 'in_progress');
    });
    emit(task);
    return renderBrief({ ...detail, git: gitOf(taskId) }, accepted, acceptMessage);
  }

  function reportProgress(taskId: number, note: string, git?: GitInput): Progress {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    requireStatus(task, ['in_progress'], 'Progress can be reported while implementing');
    const text = requireText(note, 'Note');
    const g = normalizeGit(git);
    const id = tx(() => {
      saveGit(taskId, g);
      return insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'note', ?, ?)", taskId, text, now());
    });
    emit(task);
    return one<Progress>('SELECT * FROM progress WHERE id = ?', id)!;
  }

  function submitForReview(taskId: number, summary: string, git?: GitInput): Task {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    requireStatus(task, ['in_progress'], 'Only tasks in progress can be submitted for review');
    const text = requireText(summary, 'Summary');
    const g = normalizeGit(git);
    tx(() => {
      saveGit(taskId, g);
      insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'review_summary', ?, ?)", taskId, text, now());
      setStatus(task, 'needs_review');
    });
    emit(task);
    return getTask(taskId);
  }

  function actionable(project: string): ActionItem[] {
    const p = getProject(project);
    const tasks = all<Task>('SELECT * FROM tasks WHERE project_id = ? ORDER BY id', p.id);
    const ranked: { rank: number; item: ActionItem }[] = [];
    for (const t of tasks) {
      let rank = 0;
      if (t.status === 'planning') rank = unreadCount(t.id) > 0 ? 1 : 4;
      else if (t.status === 'plan_accepted') rank = 2;
      else if (t.status === 'in_progress') rank = 3;
      else if (t.status === 'draft' && t.released) rank = 5;
      if (rank) {
        ranked.push({
          rank,
          item: { task_id: t.id, title: t.title, kind: t.kind, tags: tagsOf(t.id), status: t.status, next_step: nextStep(t) },
        });
      }
    }
    return ranked.sort((a, b) => a.rank - b.rank || a.item.task_id - b.item.task_id).map((r) => r.item);
  }

  async function waitForActivity(project: string, timeoutMs: number, signal?: AbortSignal): Promise<ActionItem[]> {
    const p = getProject(project);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const items = actionable(project);
      if (items.length) return items;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || signal?.aborted) return [];
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          events.off('change', onChange);
          signal?.removeEventListener('abort', finish);
          done();
        };
        const onChange = (e: ChangeEvent) => {
          if (e.projectId === p.id) finish();
        };
        const timer = setTimeout(finish, remaining);
        events.on('change', onChange);
        signal?.addEventListener('abort', finish, { once: true });
      });
    }
  }

  return {
    events,
    // projects
    registerProject,
    listProjects,
    // user
    createTask,
    updateTask,
    setTags,
    setReleased,
    releaseMany,
    closeTask,
    deleteTask,
    addAttachment,
    deleteAttachment,
    getAttachment,
    saveAnswer,
    addComment,
    updateComment,
    deleteComment,
    previewMessage,
    sendMessage,
    markDone,
    listTasks,
    getTaskDetail,
    claudeView,
    // claude
    claudeListTasks,
    claudeGetTask,
    claudeCreateTask,
    claudeSetTags,
    claimTask,
    submitPlan,
    startImplementation,
    reportProgress,
    submitForReview,
    actionable,
    waitForActivity,
  };
}

export type Domain = ReturnType<typeof createDomain>;
