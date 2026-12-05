import { useEffect, useState, type RefObject } from 'react';
import type { TaskDetail } from '../../../server/domain/types.ts';
import { reveal } from '../scroll.ts';
import { pendingCheck, type Reply } from './ReplyPanel.tsx';

interface Props {
  detail: TaskDetail;
  /** The task has test steps waiting for the user's results. */
  testing: boolean;
  reply: Reply;
  /** Questions of the waiting plan that have no answer yet. */
  openQuestions: number;
  onOpenQuestion: () => void;
  /** Puts the cursor in the message box. */
  onMessage: () => void;
  /** The Reply panel: the bar steps aside while it is on screen, and brings it into view after a tap. */
  panel: RefObject<HTMLElement | null>;
}

/** A text field, where the phone's keyboard is up and a bar at the bottom would be in the way. */
function isField(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable) return true;
  return el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'file'].includes(el.type);
}

/**
 * On a phone the Reply panel is at the end of a long page. This bar keeps the task's main actions
 * at the bottom of the screen until the panel itself is in view. Each button does what the panel's
 * button does, then shows the panel. CSS hides the bar on wide screens.
 */
export function ReplyBar({ detail, testing, reply, openQuestions, onOpenQuestion, onMessage, panel }: Props) {
  const { status } = detail.task;
  // Until the observer has looked, assume the panel is on screen: no bar flashing in on load.
  const [panelOnScreen, setPanelOnScreen] = useState(true);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    const el = panel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setPanelOnScreen(entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [panel]);

  useEffect(() => {
    const update = () => setTyping(isField(document.activeElement));
    // After focus has settled: while it moves, the active element is the body for a moment.
    const later = () => setTimeout(update, 0);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', later);
    update();
    return () => {
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', later);
    };
  }, []);

  const working = status === 'planning' || status === 'plan_accepted' || status === 'in_progress';
  const reviewing = status === 'needs_review' && !pendingCheck(detail);
  if (panelOnScreen || typing || reply.preview) return null;
  if (status !== 'waiting_for_me' && !reviewing && !working) return null;

  const showPanel = () => reveal(panel.current);
  /** The panel comes into view at once, and again when the action has changed what it shows. */
  function run(action: () => Promise<void>) {
    showPanel();
    void action().then(() => requestAnimationFrame(showPanel));
  }

  return (
    <div className="reply-bar" role="region" aria-label="Reply to Claude">
      {status === 'waiting_for_me' ? (
        <>
          <button type="button" className="button primary" disabled={reply.busy} onClick={() => run(() => reply.open('accept'))}>
            Accept plan
          </button>
          <button type="button" className="button" disabled={reply.busy} onClick={() => run(() => reply.open('revise'))}>
            Request changes
          </button>
          {openQuestions > 0 && (
            <button type="button" className="linkish reply-bar-note" onClick={onOpenQuestion}>
              {openQuestions} open question{openQuestions === 1 ? '' : 's'}
            </button>
          )}
        </>
      ) : reviewing ? (
        <>
          <button type="button" className="button primary" disabled={reply.busy} onClick={() => run(reply.markDone)}>
            Mark done
          </button>
          <button type="button" className="button" disabled={reply.busy} onClick={() => run(() => reply.open('review_changes'))}>
            {testing ? 'Send results' : 'Request changes'}
          </button>
        </>
      ) : (
        <button type="button" className="button" onClick={onMessage}>
          Message Claude
        </button>
      )}
    </div>
  );
}
