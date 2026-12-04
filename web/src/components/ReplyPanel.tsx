import { useEffect, useState } from 'react';
import { api, ApiError, type Preview } from '../api.ts';
import type { Message, MessageKind, TaskDetail } from '../../../server/domain/types.ts';

const KIND_LABEL: Record<MessageKind, string> = {
  revise: 'Request changes',
  accept: 'Accept plan',
  review_changes: 'Request changes',
  note: 'Message to Claude',
  check: 'Ask Claude to check',
  check_done: 'Ask Claude to check',
};

/** The user's check request Claude hasn't answered yet: the latest message, when it is a check. */
export function pendingCheck(d: TaskDetail): Message | null {
  const last = d.messages.at(-1);
  if (d.task.status !== 'needs_review' || !last || (last.kind !== 'check' && last.kind !== 'check_done')) return null;
  return d.checks.some((c) => c.message_id === last.id) ? null : last;
}

interface Props {
  detail: TaskDetail;
  /** The task has test steps waiting for the user's results. */
  testing?: boolean;
  /** Saves any answer or result still being typed, so the preview includes it. */
  flush: () => Promise<void>;
}

/**
 * The reply to Claude. Every send goes through a preview of the exact text,
 * and the server refuses the send if that text changed after you saw it.
 */
export function ReplyPanel({ detail, testing = false, flush }: Props) {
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
    try {
      if (testing) {
        // Results still unsent never reach Claude once the task is done, so ask first.
        await flush();
        const fresh = await api.task(task.id);
        const latest = Math.max(0, ...fresh.tests.map((s) => s.round));
        // Failures, skips, notes and screenshots Claude would never see.
        const unseen = fresh.tests.filter(
          (s) =>
            s.round === latest &&
            !s.sent_message_id &&
            (s.result?.outcome === 'fail' ||
              s.result?.outcome === 'skip' ||
              !!s.result?.note.trim() ||
              fresh.reply_images.some((i) => i.step_id === s.id)),
        ).length;
        if (
          unseen &&
          !window.confirm(
            `${unseen} step${unseen === 1 ? ' has' : 's have'} results you haven't sent (failures, skips, notes or screenshots). Mark it done anyway? Claude won't see them.`,
          )
        ) {
          return;
        }
      }
      await api.done(task.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // While Claude plans or builds, the reply is a message: it doesn't change the task's status.
  const working = task.status === 'planning' || task.status === 'plan_accepted' || task.status === 'in_progress';
  const canReply = task.status === 'waiting_for_me' || task.status === 'needs_review' || working;
  const drafts = detail.comments.filter((c) => !c.sent_message_id).length;
  const checking = !!pendingCheck(detail);
  const isCheck = kind === 'check' || kind === 'check_done';

  return (
    <section className="reply" aria-label="Reply to Claude">
      <h2>Reply to Claude</h2>
      {sent && <p className="ok">{sent}</p>}

      {!canReply && !sent && <p className="muted">Nothing to send right now.</p>}

      {canReply && !preview && (
        <div className="reply-actions">
          {task.status === 'waiting_for_me' ? (
            <>
              <button type="button" className="button primary" disabled={busy} onClick={() => open('accept')}>
                Accept plan
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => open('revise')}>
                Request changes
              </button>
            </>
          ) : working ? (
            <button type="button" className="button primary" disabled={busy || !drafts} onClick={() => open('note')}>
              Send to Claude
            </button>
          ) : (
            <>
              <button type="button" className="button primary" disabled={busy} onClick={markDone}>
                Mark done
              </button>
              <button type="button" className="button" disabled={busy || checking} onClick={() => open('check')}>
                Ask Claude to check
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => open('review_changes')}>
                {testing ? 'Send results to Claude' : 'Request changes'}
              </button>
            </>
          )}
          <p className="muted small">
            {working && !drafts
              ? 'To answer Claude or tell it something while it works: write under Message Claude, press Add to message, then Send to Claude.'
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
            <label className="check-allow">
              <input
                type="checkbox"
                checked={kind === 'check_done'}
                disabled={busy}
                onChange={(e) => open(e.target.checked ? 'check_done' : 'check')}
              />
              Claude may mark it done if everything looks right
            </label>
          )}
          {kind === 'accept' && (
            <>
              <label className="check-allow">
                <input type="checkbox" checked={autoDone} disabled={busy} onChange={(e) => setAutoDone(e.target.checked)} />
                Claude may mark it done when it finishes
              </label>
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
            <button
              type="button"
              className="button"
              onClick={() => {
                setKind(null);
                setPreview(null);
              }}
            >
              Keep editing
            </button>
          </div>
        </div>
      )}

      {error && <p className="error">{error}</p>}
    </section>
  );
}
