// The runner's state as lines for the menu bar's menu, and what of a change is worth telling.
import { nameOf } from '../../../../web/src/builders.ts';
import type { RunnerView } from '../shared/bridge.ts';
import { stepWords } from '../shared/steps.ts';

/** A menu does not wrap a line. */
const LINE_MAX = 120;

export interface MenuSummary {
  /** The connection, and what is wrong with it. */
  head: string[];
  count: string | null;
  running: { text: string; to: string }[];
  waiting: string | null;
  accounts: string[];
  problem: string | null;
  /** Chats that wait for the owner. */
  asks: number;
}

export interface News {
  title: string;
  body: string;
  /** An address of the page's. */
  to: string;
}

const line = (text: string) => {
  const one = text.split(/\s+/).filter(Boolean).join(' ');
  return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1)}…` : one;
};

function length(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

export function menuSummary({ link, status, chats }: RunnerView, now: number): MenuSummary {
  const asks = chats.filter((c) => c.state === 'asking').length;
  if (!status) return { head: ['The runner is not running'], count: null, running: [], waiting: null, accounts: [], problem: null, asks: 0 };
  const desk = URL.canParse(status.server) ? new URL(status.server).host : status.server;
  const head = [{ connected: `Connected to ${desk}`, reconnecting: `Reconnecting to ${desk}`, sign_in_needed: `Sign-in needed for ${desk}` }[status.connection]];
  if (link === 'old') head.push('The runner is older than this app. Restart it to chat.');
  if (status.connection_detail) head.push(line(status.connection_detail));
  if (status.paused) head.push('Paused: it starts nothing.');
  if (status.config_error) head.push(line(`The config file is wrong, so the last good one is in use: ${status.config_error}`));
  return {
    head,
    count: status.running.length ? `Running (${status.running.length} of ${status.max_active_tasks})` : 'No task is running',
    running: [
      ...status.running.map((r) => ({ text: line(`#${r.task_id} ${r.title} (${r.project}): ${stepWords(r.step).toLowerCase()} with ${nameOf(r.profile)}, for ${length(now - Date.parse(r.started_at))}`), to: `#/t/${r.task_id}` })),
      ...chats
        .filter((c) => ['starting', 'working', 'asking'].includes(c.state))
        .map((c) => ({ text: line(`${c.title} (${c.project}): ${c.state === 'asking' ? 'asks you something' : 'working'}`), to: `#/c/${c.id}` })),
    ],
    waiting: status.waiting ? `Waiting: ${status.waiting}` : null,
    accounts: status.profiles.map((p) => {
      const limit = p.limited_until && Date.parse(p.limited_until) > now ? ` (at its usage limit until ${new Date(p.limited_until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : '';
      return line(`${nameOf(p.name)}: ${p.ok ? `ok, ${p.detail}` : `not usable: ${p.detail}`}${limit}`);
    }),
    problem: status.last_problem ? line(`Last problem (${length(now - Date.parse(status.last_problem.at))} ago): ${status.last_problem.message}`) : null,
    asks,
  };
}

export function newsOf(before: RunnerView | null, after: RunnerView): News[] {
  if (!before) return [];
  const news: News[] = [];
  for (const chat of after.chats) {
    const was = before.chats.find((c) => c.id === chat.id)?.state;
    if (!was || was === chat.state) continue;
    const body =
      chat.state === 'asking'
        ? 'The agent asks you something.'
        : chat.state === 'idle' && was !== 'stopped'
          ? 'The agent is done.'
          : chat.state === 'failed'
            ? chat.detail || 'The agent failed.'
            : chat.state === 'limit'
              ? 'The account is at its usage limit.'
              : null;
    if (body) news.push({ title: chat.title, body, to: `#/c/${chat.id}` });
  }
  if (after.status?.connection === 'sign_in_needed' && before.status && before.status.connection !== 'sign_in_needed')
    news.push({ title: 'Plan desk: sign in again', body: 'The runner on this Mac is no longer signed in to Plan desk, so it starts nothing.', to: '#/settings' });
  return news;
}
