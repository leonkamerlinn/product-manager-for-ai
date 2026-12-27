// Which runs to start now. A pure function: the queue as Plan desk orders it, what is running,
// the config and the usage limits go in; the runs to start, and why the rest wait, come out.
import type { RunnerItem } from '../server/domain/types.ts';
import { isChore, isHandInStep } from '../server/domain/handIns.ts';
import { ANTIGRAVITY } from './antigravity.ts';
import type { RunnerConfig } from './config.ts';

export interface PlannedRun {
  item: RunnerItem;
  /** The driver that runs it. */
  profile: string;
  /** The session to resume; null starts a new one. */
  sessionId: string | null;
}

export interface ScheduleInput {
  items: RunnerItem[];
  /** The ids of the tasks that have a run in flight. */
  running: number[];
  /** The ids of the tasks that the runner itself is at. That takes no place of an agent, and no agent starts beside it. */
  busy?: number[];
  config: RunnerConfig;
  /** By profile: the time (ms) its usage limit is over. */
  limited: Record<string, number>;
  /** By task id: the time (ms) before which a failed step is not tried again. */
  notBefore?: Record<number, number>;
  /** By profile: why its CLI cannot run on this Mac now (not installed, not on the PATH). */
  unusable?: Record<string, string>;
  /** By task id: why its step must not start yet (the pull request it builds on is not merged). */
  held?: Record<number, string>;
  now: number;
}

export interface Schedule {
  start: PlannedRun[];
  skipped: { task_id: number; reason: string }[];
  /** The skipped ones that are held, or are a step of a build that was handed in: Plan desk is told that they wait, and why. */
  held: { item: RunnerItem; reason: string }[];
}

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);

/** Its limits are of five hours and of a week: a time alone could be any day's. */
export function atItsLimit(until: number, now: number): string {
  const day = until - now > 20 * 3_600_000 ? `${new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })}, ` : '';
  return `Antigravity has reached its usage limit. It goes on by itself when that is over: ${day}${hhmm(until)} UTC.`;
}

export function schedule({ items, running, busy = [], config, limited, notBefore = {}, unusable = {}, held: heldFor = {}, now }: ScheduleInput): Schedule {
  const start: PlannedRun[] = [];
  const held: Schedule['held'] = [];
  const skipped: Schedule['skipped'] = [];
  const skip = (item: RunnerItem, reason: string) => skipped.push({ task_id: item.task_id, reason });
  /** The steps of a build that was handed in: whoever wonders where it is reads why it waits. */
  const wait = (item: RunnerItem, reason: string) => {
    skip(item, reason);
    if (isHandInStep(item.key)) held.push({ item, reason });
  };
  const isLimited = (profile: string) => (limited[profile] ?? 0) > now;
  const free = Math.max(0, config.max_active_tasks - running.length);
  const seen = new Set([...running, ...busy]);

  for (const item of items) {
    // One run per task at a time.
    if (seen.has(item.task_id)) continue;
    seen.add(item.task_id);
    // The runner does these itself (chores.ts).
    if (isChore(item.key)) continue;
    if (config.paused) {
      wait(item, 'The runner is paused.');
      continue;
    }
    if (item.execution.agent_profile === 'manual') {
      skip(item, 'Set to run by hand.');
      continue;
    }
    // It gave up on a step, not on the task: a new step is tried again.
    if (item.runtime?.state === 'gave_up' && item.runtime.item_key === item.key) {
      skip(item, 'The runner gave up on this step. Press Try again on the task.');
      continue;
    }
    if (!config.repos[item.project]) {
      wait(item, `No repository for project "${item.project}" in the runner's config.`);
      continue;
    }
    const wanted = item.execution.agent_profile ?? config.default_profile;
    // It hands over to nobody, and takes over from nobody: that Claude builds instead is the owner's to say.
    const byAntigravity = wanted === ANTIGRAVITY;
    if (byAntigravity) {
      const cannot = !config.antigravity.on
        ? 'Antigravity is off on this Mac. Switch it on in the settings of the app, or let Claude build it.'
        : (unusable[wanted] ?? (isLimited(wanted) ? atItsLimit(limited[wanted], now) : null));
      if (cannot) {
        skip(item, cannot);
        held.push({ item, reason: cannot });
        continue;
      }
    } else if (!config.drivers[wanted]) {
      wait(item, `No driver named "${wanted}" on this Mac.`);
      continue;
    }
    const names = Object.keys(config.drivers);
    const other = names.find((name) => !isLimited(name) && !unusable[name]);
    // What the orchestrator does begins in a session of its own: whoever can takes it.
    const anyone = /^(?:review|finish):/.test(item.key);
    // Starting it would fail three times and give up on every task in the queue.
    if (!byAntigravity && unusable[wanted] && !(anyone && other)) {
      wait(item, `The "${wanted}" profile cannot run: ${unusable[wanted]}`);
      continue;
    }
    if (heldFor[item.task_id]) {
      skip(item, heldFor[item.task_id]);
      held.push({ item, reason: heldFor[item.task_id] });
      continue;
    }
    if ((notBefore[item.task_id] ?? 0) > now) {
      skip(item, 'Waits a moment before its next attempt.');
      continue;
    }
    // A profile at its usage limit hands over to another one.
    const profile = isLimited(wanted) || unusable[wanted] ? other : wanted;
    if (!profile) {
      if (names.every(isLimited)) {
        const first = Math.min(...names.map((name) => limited[name]));
        wait(item, `Every profile has reached its usage limit. The first is free again at ${hhmm(first)} UTC.`);
      } else {
        wait(item, `The "${wanted}" profile has reached its usage limit and no other profile can take over. It is free again at ${hhmm(limited[wanted])} UTC.`);
      }
      continue;
    }
    if (start.length >= free) {
      const n = config.max_active_tasks;
      wait(item, `Waits for a free place: ${n} ${n === 1 ? 'task runs' : 'tasks run'} at once.`);
      continue;
    }
    start.push({ item, profile, sessionId: item.runtime?.session_id ?? null });
  }
  return { start, skipped, held };
}
