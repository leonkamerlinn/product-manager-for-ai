import { useContext } from 'react';
import { NotifyContext } from '../useNotify.ts';
import { switchHelp } from '../push.ts';

/**
 * Notify me. In the top bar for a mouse; on the home page for a finger, where the top bar is too
 * crowded to hold it (the stylesheet shows one of the two).
 */
export function NotifySwitch() {
  const notify = useContext(NotifyContext);
  if (!notify?.available) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={notify.on}
      aria-busy={notify.busy}
      className="notify-switch"
      title={switchHelp(notify.available)}
      onClick={notify.toggle}
    >
      Notify me
    </button>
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
