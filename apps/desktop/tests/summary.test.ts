// The menu bar's lines, and what is worth a notification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { menuSummary, newsOf } from '../src/main/summary.ts';
import type { Chat, RunnerStatus, RunnerView } from '../src/shared/bridge.ts';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const status = (more: Partial<RunnerStatus> = {}): RunnerStatus => ({
  version: 1, pid: 1, runner_id: 'r', host: 'mac', runner_version: '1', server: 'https://desk.example', updated_at: ago(0),
  connection: 'connected', connection_detail: '', paused: false, max_active_tasks: 4, running: [], waiting: 0, skipped: [], profiles: [], config_error: null, last_problem: null, ...more,
});
const chat = (id: number, state: Chat['state'], more: Partial<Chat> = {}) => ({ id, title: `Chat ${id}`, project: 'shop', state, detail: '', ...more }) as Chat;
const view = (more: Partial<RunnerView> = {}): RunnerView => ({ link: 'up', status: status(), chats: [], stopped: [], lost: [], projects: [], missing: [], cloning: [], accounts: [], usual_account: 'claude2', ...more });

test('a runner that is not there, or from before', () => {
  assert.deepEqual(menuSummary(view({ link: 'down', status: null }), NOW).head, ['The runner is not running']);
  assert.deepEqual(menuSummary(view({ link: 'old' }), NOW).head, ['Connected to desk.example', 'The runner is older than this app. Restart it to chat.']);
});

test('what runs, and what each account can do', () => {
  const s = menuSummary(
    view({
      status: status({
        paused: true,
        connection: 'reconnecting',
        connection_detail: 'No network.',
        config_error: 'x '.repeat(200),
        running: [{ task_id: 5, title: 'Login\nloops', project: 'shop', profile: 'antigravity', step: 'build:1', attempt: 1, started_at: ago(61), pid: 9 }],
        waiting: 2,
        profiles: [
          { name: 'claude', ok: false, detail: 'not signed in', limited_until: null },
          { name: 'claude2', ok: true, detail: 'max', limited_until: ago(5) },
        ],
        last_problem: { at: ago(3000), message: 'Oh.' },
      }),
      chats: [chat(1, 'working'), chat(2, 'asking'), chat(3, 'idle')],
    }),
    NOW,
  );
  assert.deepEqual(s.head.slice(0, 3), ['Reconnecting to desk.example', 'No network.', 'Paused: it starts nothing.']);
  assert.equal(s.head[3].length, 120);
  assert.equal(s.count, 'Running (1 of 4)');
  assert.deepEqual(s.running, [
    { text: '#5 Login loops (shop): building the plan with Antigravity, for 1 h', to: '#/t/5' },
    { text: 'Chat 1 (shop): working', to: '#/c/1' },
    { text: 'Chat 2 (shop): asks you something', to: '#/c/2' },
  ]);
  assert.equal(s.waiting, 'Waiting: 2');
  assert.deepEqual(s.accounts, ['claude: not usable: not signed in', 'claude2: ok, max']);
  assert.equal(s.problem, 'Last problem (2 d ago): Oh.');
  assert.equal(s.asks, 1);
});

test('what is news: a chat that asks, is done or failed, and a lost sign-in; each once', () => {
  const before = view({ chats: [chat(1, 'working'), chat(2, 'working'), chat(3, 'idle'), chat(4, 'working'), chat(5, 'working')] });
  const after = view({ status: status({ connection: 'sign_in_needed' }), chats: [chat(1, 'asking'), chat(2, 'idle'), chat(3, 'idle'), chat(4, 'failed', { detail: 'It broke.' }), chat(5, 'stopped')] });
  assert.deepEqual(newsOf(before, after), [
    { title: 'Chat 1', body: 'The agent asks you something.', to: '#/c/1' },
    { title: 'Chat 2', body: 'The agent is done.', to: '#/c/2' },
    { title: 'Chat 4', body: 'It broke.', to: '#/c/4' },
    { title: 'Plan desk: sign in again', body: 'The runner on this Mac is no longer signed in to Plan desk, so it starts nothing.', to: '#/settings' },
  ]);
  assert.deepEqual(newsOf(after, after), []);
  // The first look at the runner is no news.
  assert.deepEqual(newsOf(null, after), []);
});
