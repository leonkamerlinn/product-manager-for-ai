import { useContext } from 'react';
import { NotifyContext } from '../useNotify.ts';
import { NotifyInfo } from './Explanations.tsx';

/**
 * Notify me, with what it does behind the info icon. In the top bar for a mouse; on the home page
 * for a finger, where the top bar is too crowded to hold it (the stylesheet shows one of the two).
 */
export function NotifySwitch() {
  const notify = useContext(NotifyContext);
  if (!notify?.available) return null;
  return (
    <span className="notify">
      <button type="button" role="switch" aria-checked={notify.on} aria-busy={notify.busy} className="notify-switch" onClick={notify.toggle}>
        Notify me
      </button>
      <NotifyInfo available={notify.available} />
    </span>
  );
}

/** Why the switch isn't on, or what is limited. Says nothing while all is well. */
export function NotifyNote({ className = 'notify-note' }: { className?: string }) {
  const notify = useContext(NotifyContext);
  if (!notify?.note) return null;
  return (
    <span className={className} role="status">
      {notify.note}
    </span>
  );
}
