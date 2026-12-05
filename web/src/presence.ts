// One line that says whether Claude is working on a project, from the time of its last call.
// A working Claude calls at least every two minutes: wait_for_activity returns after 110 s at most.
import { ago } from './time.ts';

export interface Presence {
  /** ok: connected now. quiet: just the time of the last call. warn: tasks wait and Claude is not calling. */
  tone: 'ok' | 'quiet' | 'warn';
  text: string;
}

const CONNECTED_MS = 3 * 60_000;
const STALE_MS = 30 * 60_000;

/**
 * @param lastCallAt when Claude last called for the project (ISO), or null if never
 * @param waiting how many of the project's tasks are with Claude
 * @returns the line, or null when there is nothing worth saying
 */
export function presence(lastCallAt: string | null, waiting: number, now = Date.now()): Presence | null {
  const at = lastCallAt === null ? NaN : Date.parse(lastCallAt);
  if (Number.isNaN(at)) {
    if (waiting <= 0) return null;
    return { tone: 'warn', text: "Claude hasn't called for this project yet. Run /pm:work in this repository." };
  }
  const when = ago(lastCallAt as string, now);
  const age = now - at;
  if (age <= CONNECTED_MS) return { tone: 'ok', text: `Claude is connected (last call ${when}).` };
  if (age <= STALE_MS || waiting <= 0) return { tone: 'quiet', text: `Claude's last call: ${when}.` };
  return {
    tone: 'warn',
    text: `Claude's last call was ${when} and ${waiting} task${waiting === 1 ? ' waits' : 's wait'} for it. If it stopped, run /pm:work in this repository.`,
  };
}
