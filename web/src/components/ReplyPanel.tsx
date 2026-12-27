import { useEffect, useState, type Ref } from 'react';
import { api, ApiError, type Preview } from '../api.ts';
import { href } from '../nav.ts';
import { suggestion } from '../builders.ts';
import { pendingCheck } from '../checks.ts';
import { useProjectInfo } from '../projects.ts';
import { AutoDoneInfo, CheckDoneInfo, ReplyInfo } from './Explanations.tsx';
import type { Message, MessageKind, TaskDetail } from '../../../server/domain/types.ts';

const KIND_LABEL: Record<MessageKind, string> = {
  revise: 'Request changes',
  accept: 'Accept plan',
  review_changes: 'Request changes',
  note: 'Message to Claude',
  check: 'Ask Claude to check',
  check_done: 'Ask Claude to check',
};

export { pendingCheck };

/** The reply being prepared. The panel and the phone's reply bar both drive it. */
export interface Reply {
  /** The kind of the open preview. */
  kind: MessageKind | null;
  preview: Preview | null;
  notice: string | null;
  error: string | null;
  busy: boolean;
  /** What to say after a send. */
  sent: string | null;
  autoDone: boolean;
  setAutoDone: (allow: boolean) => void;
  /** Saves what is being typed, then shows the exact text that would go to Claude. */
  open: (kind: MessageKind) => Promise<void>;
  /** Closes the preview: keep editing. */
  cancel: () => void;
  send: () => Promise<void>;
  markDone: () => Promise<void>;
}

/**
 * The reply to Claude. Every send goes through a preview of the exact text,
 * and the server refuses the send if that text changed after you saw it.
 * `flush` saves any answer, result or comment still being typed, so the preview includes it.
 */
export function useReply(detail: TaskDetail, { testing, flush }: { testing: boolean; flush: () => Promise<void> }): Reply {
  const { task } = detail;
  const [kind, setKind] = useState<MessageKind | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  // "Claude may mark it done when it finishes", sent with the accept. Starts as the task's setting.
  const [autoDone, setAutoDone] = useState(false);

  async function open(k: MessageKind) {
    setError(null);
    setNotice(null);
    setSent(null);
    setBusy(true);
    try {
      await flush();
      setPreview(await api.preview(task.id, k));
      if (k === 'accept' && kind !== 'accept') setAutoDone(!!detail.auto_done);
      setKind(k);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Keep an open preview in sync with the server, and say so when it changes.
  useEffect(() => {
    if (!kind || !preview) return;
    let cancelled = false;
    api.preview(task.id, kind).then((p) => {
      if (cancelled || p.hash === preview.hash) return;
      setPreview(p);
      setNotice('The message changed. This is the current text.');
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  async function send() {
    if (!kind || !preview) return;
    setBusy(true);
    setError(null);
    try {
      // Save anything typed since the preview: if it changed the text, the server refuses (412) and shows the new text.
      await flush();
      await api.send(task.id, kind, preview.hash, kind === 'accept' ? autoDone : undefined);
      setSent(
        kind === 'accept'
          ? autoDone
            ? 'Accepted. Claude can start implementing, and marks it done when it finishes.'
            : 'Accepted. Claude can start implementing.'
          : kind === 'note'
            ? 'Sent. Claude reads it at its next step.'
            : kind === 'check'
              ? 'Sent. Claude checks your results and tells you what it finds.'
              : kind === 'check_done'
                ? 'Sent. If everything looks right, Claude marks it done.'
                : 'Sent to Claude.',
      );
      setKind(null);
      setPreview(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        setPreview(await api.preview(task.id, kind));
        setNotice('The message changed since you opened it. Check the current text and send again.');
      } else {
        setError((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function markDone() {
    setBusy(true);
    setError(null);
    try {
      // Results and comments still unsent never reach Claude once the task is done, so ask first.
      await flush();
      const fresh = await api.task(task.id);
      const latest = Math.max(0, ...fresh.tests.map((s) => s.round));
      // Failures, skips, notes and screenshots Claude would never see.
      const unseen = testing
        ? fresh.tests.filter(
            (s) =>
              s.round === latest &&
              !s.sent_message_id &&
              (s.result?.outcome === 'fail' ||
                s.result?.outcome === 'skip' ||
                !!s.result?.note.trim() ||
                fresh.reply_images.some((i) => i.step_id === s.id)),
          ).length
        : 0;
      const comments = fresh.comments.filter((c) => !c.sent_message_id).length;
      const unsent = [
        unseen ? `${unseen} step${unseen === 1 ? ' has' : 's have'} results you haven't sent (failures, skips, notes or screenshots)` : '',
        comments ? `${unseen ? 'you have ' : 'You have '}${comments} comment${comments === 1 ? '' : 's'} you haven't sent` : '',
      ].filter(Boolean);
      if (
        unsent.length &&
        !window.confirm(`${unsent.join(', and ')}. Mark it done anyway? Claude won't see ${unseen + comments === 1 ? 'it' : 'them'}.`)
      ) {
        return;
      }
      await api.done(task.id);
      setSent('Marked done.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    setKind(null);
    setPreview(null);
  }

  return { kind, preview, notice, error, busy, sent, autoDone, setAutoDone, open, cancel, send, markDone };
}

interface Props {
  detail: TaskDetail;
  /** The task has test steps waiting for the user's results. */
  testing?: boolean;
  /** Something is typed in the comment box: it goes out with the reply. */
  typed: boolean;
  /** Comments the user deleted, which no longer count as something to send. */
  hidden: ReadonlySet<number>;
  reply: Reply;
  /**
   * Where to go once this task is answered: the project's next task that needs you, if any; without
   * one, `elsewhere` says what needs you in the other projects. Left out until known.
   */
  next?: { project: string; task: { id: number; title: string } | null; elsewhere?: string | null };
  ref?: Ref<HTMLElement>;
}

export function ReplyPanel({ detail, testing = false, typed, hidden, reply, next, ref }: Props) {
  const { task } = detail;
  const { kind, preview, notice, error, busy, sent, autoDone, setAutoDone, open, send, markDone } = reply;
  const builder = suggestion(detail, useProjectInfo(detail.project.name)?.runner);
  // While Claude plans or builds, the reply is a message: it doesn't change the task's status.
  const working = task.status === 'planning' || task.status === 'plan_accepted' || task.status === 'in_progress';
  const canReply = task.status === 'waiting_for_me' || task.status === 'needs_review' || working;
  const hasMessage = typed || detail.comments.some((c) => !c.sent_message_id && !hidden.has(c.id));
  const checking = !!pendingCheck(detail);
  const isCheck = kind === 'check' || kind === 'check_done';

  return (
    <section className="reply" aria-label="Reply to Claude" ref={ref}>
      <h2>Reply to Claude</h2>
      {sent && <p className="ok">{sent}</p>}
      {sent && next && (
        <p className="reply-next">
          {next.task ? (
            <>
              Next: <a href={href.task(next.task.id)}>#{next.task.id} {next.task.title}</a>
            </>
          ) : (
            <>
              Nothing else needs you in {next.project}.
              {next.elsewhere && (
                <>
                  {' '}
                  <a href={href.home}>{next.elsewhere}</a>.
                </>
              )}
            </>
          )}
        </p>
      )}

      {!canReply && !sent && <p className="muted">Nothing to send right now.</p>}

      {canReply && !preview && builder && (
        <div className="who-builds small">
          <strong>{builder.title}</strong>
          <p className="muted">{builder.why}</p>
        </div>
      )}

      {canReply && !preview && (
        <div className="reply-actions">
          {task.status === 'waiting_for_me' ? (
            <>
              <button type="button" className="button primary" disabled={busy} onClick={() => open('accept')}>
                Accept plan
              </button>
              <span className="with-info">
                <button type="button" className="button" disabled={busy} onClick={() => open('revise')}>
                  Request changes
                </button>
                <ReplyInfo stage="plan" testing={testing} />
              </span>
            </>
          ) : working ? (
            <span className="with-info">
              <button type="button" className="button primary" disabled={busy || !hasMessage} onClick={() => open('note')}>
                Send to Claude
              </button>
              <ReplyInfo stage="working" testing={testing} />
            </span>
          ) : (
            <>
              <button type="button" className="button primary" disabled={busy} onClick={markDone}>
                Mark done
              </button>
              <button type="button" className="button" disabled={busy || checking} onClick={() => open('check')}>
                Ask Claude to check
              </button>
              <span className="with-info">
                <button type="button" className="button" disabled={busy} onClick={() => open('review_changes')}>
                  {testing ? 'Send results to Claude' : 'Request changes'}
                </button>
                <ReplyInfo stage="review" testing={testing} />
              </span>
            </>
          )}
          <p className="muted small">
            {working && !hasMessage
              ? 'To answer Claude or tell it something while it works, write under Message Claude.'
              : checking
                ? "Claude hasn't answered your last check yet. You can still mark it done or request changes."
                : "You'll see the exact message before anything is sent."}
          </p>
        </div>
      )}

      {preview && kind && (
        <div className="outbox">
          <div className="outbox-head">
            <strong>{testing && kind === 'review_changes' ? 'Send results' : KIND_LABEL[kind]}</strong>
            <span className="muted small">This exact text goes to Claude</span>
          </div>
          {notice && <p className="notice">{notice}</p>}
          {isCheck && (
            <div className="with-info">
              <label className="check-allow">
                <input
                  type="checkbox"
                  checked={kind === 'check_done'}
                  disabled={busy}
                  onChange={(e) => open(e.target.checked ? 'check_done' : 'check')}
                />
                Claude may mark it done if everything looks right
              </label>
              <CheckDoneInfo />
            </div>
          )}
          {kind === 'accept' && (
            <>
              <div className="with-info">
                <label className="check-allow">
                  <input type="checkbox" checked={autoDone} disabled={busy} onChange={(e) => setAutoDone(e.target.checked)} />
                  Claude may mark it done when it finishes
                </label>
                <AutoDoneInfo />
              </div>
              {autoDone && (
                <p className="muted small">You won't need to review it, unless Claude gives you test steps. You can untick this until Claude finishes.</p>
              )}
            </>
          )}
          {preview.body ? <pre className="outbox-text">{preview.body}</pre> : null}
          {preview.blockers.length > 0 && (
            <ul className="blockers">
              {preview.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          <div className="reply-actions">
            <button type="button" className="button primary" disabled={busy || preview.blockers.length > 0} onClick={send}>
              {kind === 'accept' ? 'Accept and send' : 'Send to Claude'}
            </button>
            <button type="button" className="button" onClick={reply.cancel}>
              Keep editing
            </button>
          </div>
        </div>
      )}

      {error && <p className="error">{error}</p>}
    </section>
  );
}
