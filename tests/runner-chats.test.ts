// Chats with an agent, through a stand-in for its CLI that talks the real one's two-way format.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChats, type Chats, type ChatEvent, type Limits } from '../runner/chat/chats.ts';
import { defaultConfig, type RepoConfig, type RunnerConfig } from '../runner/config.ts';
import type { FeedEntry } from '../runner/feed.ts';
import type { DeskState } from '../runner/desks.ts';
import type { ToClose } from '../server/domain/types.ts';
import { withRepoLock } from '../runner/lock.ts';
import { isolateGit, makeRepoWithRemote, sh, tmp } from './support/git.ts';
import { alive, fakeClaudeCommand, until } from './support/runner.ts';

isolateGit();

interface Start {
  args: string[];
  cwd: string;
  pid: number;
  session: string;
  resumed: boolean;
  configDir: string | null;
  branch: string | null;
}

function desk(t: TestContext, o: { repo?: Partial<RepoConfig>; fake?: object; quietMs?: number; interruptMs?: number; startMs?: number } = {}) {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const dir = tmp('fake');
  const command = fakeClaudeCommand(dir, 'fake-chat.ts');
  const base = defaultConfig();
  const config: RunnerConfig = {
    ...base,
    default_profile: 'claude2',
    drivers: { claude: { ...base.drivers.claude, command }, claude2: { ...base.drivers.claude, command, config_dir: join(home, 'two') } },
    repos: { alpha: { path: repo, ...o.repo } },
  };
  const events: ChatEvent[] = [];
  const limited = new Map<string, number>();
  const found: [string, DeskState][] = [];
  const toClose: ToClose[] = [];
  const limits: Limits = { until: (p) => limited.get(p) ?? 0, note: (p, until) => void limited.set(p, until) };
  const all: Chats[] = [];
  const make = () => {
    const chats = createChats({ home, config: () => config, limits, desks: { told: (...said) => void found.push(said) }, closeTasks: async (tasks) => (toClose.push(...tasks), tasks.map((x) => ({ id: x.id, title: `Task ${x.id}`, project: 'alpha', why: x.why, status: 'done', refused: null, waiting: [] }))), socket: join(home, 'runner.sock'), onEvent: (e) => events.push(e), env: { FAKE_CHAT: JSON.stringify({ dir, ...o.fake }) }, quietMs: o.quietMs ?? 60_000, interruptMs: o.interruptMs ?? 5000, startMs: o.startMs ?? 10_000 });
    all.push(chats);
    return chats;
  };
  t.after(async () => {
    for (const c of all) await c.stop();
  });
  const chats = make();
  const starts = (): Start[] => (existsSync(join(dir, 'starts.jsonl')) ? readFileSync(join(dir, 'starts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const state = (id: number, want: string, c = chats) =>
    until(() => {
      const chat = c.list().find((x) => x.id === id);
      return chat?.state === want ? chat : null;
    }, `chat ${id} to be ${want} (it is ${c.list().find((x) => x.id === id)?.state}: ${c.list().find((x) => x.id === id)?.detail})`);
  /** Sends a message and waits until the agent is done with it. */
  const say = async (id: number, text: string, c = chats) => {
    c.send(id, { text });
    return state(id, 'idle', c);
  };
  const begin = async (text: string) => {
    const chat = chats.create({ project: 'alpha', text });
    return state(chat.id, 'idle');
  };
  return { repo, remote, home, dir, config, events, limited, found, toClose, make, chats, starts, state, say, begin };
}
const kinds = (feed: FeedEntry[]) => feed.map((e) => e.kind);
const texts = (feed: FeedEntry[], kind: string) => feed.filter((e) => e.kind === kind).map((e) => String(e.data.text));
const last = <T>(list: T[]) => list[list.length - 1];

test('a chat edits its own copy right away, and a second message goes on in the same process', async (t) => {
  const d = desk(t);
  const made = d.chats.create({ project: 'alpha', text: 'write a.txt hello\nsay Made it.', model: 'opus', effort: 'high' });
  assert.equal(made.state, 'starting');
  assert.equal(made.title, 'write a.txt hello');
  assert.equal(made.account, 'claude2', 'the default account');
  const chat = await d.state(made.id, 'idle');
  assert.equal(chat.worktree, join(d.home, 'worktrees', 'alpha', `chat-${chat.id}`));
  assert.equal(chat.branch, `pm/chat-${chat.id}-write-a-txt-hello`);
  assert.equal(readFileSync(join(chat.worktree!, 'a.txt'), 'utf8'), 'hello\n');
  assert.equal(existsSync(join(d.repo, 'a.txt')), false);

  let view = d.chats.view(chat.id);
  assert.deepEqual(kinds(view.feed), ['you', 'edit', 'result', 'text', 'turn']);
  assert.deepEqual(view.feed.map((e) => e.seq), [1, 2, 3, 4, 5]);
  assert.equal(view.feed[0].data.text, 'write a.txt hello\nsay Made it.');
  assert.equal(last(view.feed).data.outcome, 'ok');
  assert.deepEqual([view.question, view.writing, view.chat.queued], [null, null, []]);
  assert.match(view.told, /chat with the owner/);

  await d.say(chat.id, 'recall');
  view = d.chats.view(chat.id);
  assert.equal(last(texts(view.feed, 'text')), 'write a.txt hello\nsay Made it. | recall');
  assert.equal(d.starts().length, 1);
  const [start] = d.starts();
  assert.equal(start.cwd.endsWith(`chat-${chat.id}`), true);
  assert.equal(start.configDir, join(d.home, 'two'));
  assert.equal(start.branch, chat.branch);
  assert.equal(start.args[start.args.indexOf('--model') + 1], 'opus');
  assert.equal(start.args[start.args.indexOf('--append-system-prompt') + 1], view.told);
  const settings = JSON.parse(readFileSync(start.args[start.args.indexOf('--settings') + 1], 'utf8'));
  assert.deepEqual(settings.allowedMcpServers, [{ serverName: 'pm' }, { serverName: 'plandesk-chat' }], "no other tool server unless the account lists it, and the chat's own");
  assert.equal(settings.hooks.PreToolUse.length, 1, 'the guard, and no hand-in gate');

  // What a window that is open gets, as it comes.
  const deltas = d.events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.ok(deltas.startsWith('Made it.'));
  assert.ok(d.events.some((e) => e.type === 'entry' && e.entry.kind === 'edit'));
  assert.ok(d.events.some((e) => e.type === 'chat'));
});

test('what the agent may not do by itself waits for the owner, who allows or refuses it', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'run echo hi > drink.txt' });
  await d.state(id, 'asking');
  const { question, chat } = d.chats.view(id);
  assert.deepEqual({ tool: question!.tool, input: question!.input }, { tool: 'Bash', input: { command: 'echo hi > drink.txt' } });
  assert.throws(() => d.chats.answer(id, { question: 'another', allow: true }), /no longer waits/);
  d.chats.answer(id, { question: question!.id, allow: true });
  await d.state(id, 'idle');
  assert.equal(readFileSync(join(chat.worktree!, 'drink.txt'), 'utf8'), 'hi\n');

  d.chats.send(id, { text: 'run rm drink.txt' });
  await d.state(id, 'asking');
  d.chats.answer(id, { question: d.chats.view(id).question!.id, allow: false, message: 'Leave it' });
  await d.state(id, 'idle');
  assert.ok(existsSync(join(chat.worktree!, 'drink.txt')));

  d.chats.send(id, { text: 'choose' });
  await d.state(id, 'asking');
  d.chats.answer(id, { question: d.chats.view(id).question!.id, allow: true, answers: { 'Tea or coffee?': 'Coffee' } });
  await d.state(id, 'idle');
  const { feed } = d.chats.view(id);
  assert.equal(last(texts(feed, 'text')), 'You chose Coffee');
  assert.deepEqual(feed.filter((e) => e.kind === 'ask').map((e) => [e.data.tool, e.data.summary, e.data.allowed, e.data.message]), [
    ['Bash', 'echo hi > drink.txt', true, ''],
    ['Bash', 'rm drink.txt', false, 'Leave it'],
    ['AskUserQuestion', 'Tea or coffee?', true, 'Coffee'],
  ]);
});

test('a message sent while the agent works is read at its next step; "now" stops what it does first', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'say One\nhang' });
  await until(() => texts(d.chats.view(id).feed, 'text').includes('One'), 'its first words');
  d.chats.send(id, { text: 'say Two\nhang' });
  await until(() => texts(d.chats.view(id).feed, 'text').includes('Two'), 'the message to be read');
  assert.deepEqual(kinds(d.chats.view(id).feed), ['you', 'text', 'you', 'text'], 'in the same turn');

  d.chats.send(id, { text: 'say Three', now: true });
  await d.state(id, 'idle');
  const { feed, chat } = d.chats.view(id);
  assert.deepEqual(kinds(feed), ['you', 'text', 'you', 'text', 'turn', 'you', 'text', 'turn']);
  assert.deepEqual(feed.filter((e) => e.kind === 'turn').map((e) => e.data.outcome), ['stopped', 'ok']);
  assert.deepEqual(chat.queued, []);
  assert.equal(d.starts().length, 1);
});

test('stop stops: a message not read yet comes back to the owner, and the next one goes on', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'run sleep 1' });
  await d.state(id, 'asking');
  d.chats.send(id, { text: 'say Not yet' });
  await until(() => d.chats.view(id).chat.queued.length === 1);
  assert.deepEqual(await d.chats.halt(id), { text: 'say Not yet', images: [] });
  await d.state(id, 'stopped');
  const { feed, question, chat } = d.chats.view(id);
  assert.deepEqual([question, chat.queued], [null, []]);
  assert.deepEqual(texts(feed, 'you'), ['run sleep 1']);
  await d.say(id, 'recall');
  assert.equal(last(texts(d.chats.view(id).feed, 'text')), 'run sleep 1 | recall');
  // Nothing to stop: nothing happens.
  assert.equal(await d.chats.halt(id), null);
  assert.equal(d.chats.view(id).chat.state, 'idle');
});

test('an agent that takes no notice of stop is ended, and its session goes on in a new process', async (t) => {
  const d = desk(t, { fake: { deaf: true }, interruptMs: 100 });
  const { id } = d.chats.create({ project: 'alpha', text: 'say One\nhang' });
  await until(() => texts(d.chats.view(id).feed, 'text').length === 1);
  await d.chats.halt(id);
  await d.state(id, 'stopped');
  await until(() => !alive(d.starts()[0].pid), 'the process to end');
  await d.say(id, 'recall');
  assert.equal(d.starts()[1].resumed, true);
  assert.equal(last(texts(d.chats.view(id).feed, 'text')), 'say One\nhang | recall');
});

test('undo puts the files back to before a message, the agent hears of it, and the undo can be undone', async (t) => {
  const d = desk(t);
  const { id, worktree } = await d.begin('write a.txt one');
  await d.say(id, 'write a.txt two\nwrite b.txt new');
  const a = join(worktree!, 'a.txt');
  const [, second] = d.chats.view(id).feed.filter((e) => e.kind === 'you').map((e) => Number(e.data.n));
  await d.chats.undo(id, second);
  assert.equal(readFileSync(a, 'utf8'), 'one\n');
  assert.equal(existsSync(join(worktree!, 'b.txt')), false);
  const note = last(d.chats.view(id).feed);
  assert.equal(note.kind, 'note');
  assert.match(String(note.data.text), /before "write a\.txt two/);

  await d.say(id, 'recall');
  assert.match(last(texts(d.chats.view(id).feed, 'text')), /files are back to how they were before "write a\.txt two.*recall$/s);
  assert.equal(last(texts(d.chats.view(id).feed, 'you')), 'recall', "the owner's words are shown as they wrote them");

  await d.chats.undo(id, Number(note.data.n));
  assert.equal(readFileSync(a, 'utf8'), 'two\n');
  await assert.rejects(d.chats.undo(id, 99), /nothing to go back to/);
});

test('keep commits to the chat branch, discard puts back, and the agent hears of both', async (t) => {
  const d = desk(t);
  const { id, worktree, branch } = await d.begin('write a.txt one\nwrite b.txt two\nwrite c.txt three');
  await d.chats.keep(id, ['a.txt'], null);
  assert.equal(sh(worktree!, 'log', '-1', '--format=%s', branch!), 'write a.txt one');
  await d.chats.discard(id, ['b.txt']);
  await d.chats.keep(id, null, 'The rest');
  assert.equal(sh(worktree!, 'log', '-1', '--format=%s', branch!), 'The rest');
  assert.equal(existsSync(join(worktree!, 'b.txt')), false);
  assert.equal(sh(worktree!, 'status', '--porcelain'), '');
  assert.deepEqual(texts(d.chats.view(id).feed, 'note'), ['You kept a.txt.', 'You discarded the changes to b.txt.', 'You kept c.txt.']);
  await d.say(id, 'recall');
  assert.match(last(texts(d.chats.view(id).feed, 'text')), /kept \(committed\) a\.txt.*discarded the changes to b\.txt/s);
  await assert.rejects(d.chats.keep(id, null, null), /nothing to keep/i);
});

test('while the agent works, its files are its own: no undo, keep, discard or close', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'write a.txt x\nhang' });
  await until(() => kinds(d.chats.view(id).feed).includes('edit'));
  for (const refused of [d.chats.undo(id, 1), d.chats.keep(id, null, null), d.chats.discard(id, null), d.chats.close(id)]) await assert.rejects(refused, /agent is working/);
  assert.throws(() => d.chats.send(id, { text: 'x', model: 'haiku' }), /agent is working/, 'nor another model in the middle of an answer');
});

test('a quiet chat gives its memory back, and the next message goes on where it was, with the model asked for', async (t) => {
  const d = desk(t, { quietMs: 50 });
  const { id } = await d.begin('say One');
  await until(() => !alive(d.starts()[0].pid), 'the process to end');
  assert.equal(d.chats.view(id).chat.state, 'idle');
  d.chats.send(id, { text: 'recall', model: 'haiku', effort: null });
  await until(() => last(texts(d.chats.view(id).feed, 'text')) === 'say One | recall');
  const start = d.starts()[1];
  assert.equal(start.resumed, true);
  assert.equal(start.args[start.args.indexOf('--model') + 1], 'haiku');
});

test('a runner that starts again stops what the last one left, and the chat goes on from there', async (t) => {
  const d = desk(t);
  const host = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, 'support/chat-host.ts'), JSON.stringify({ home: d.home, config: d.config, env: { FAKE_CHAT: JSON.stringify({ dir: d.dir }) }, text: 'say One\nhang' })], { stdio: 'inherit' });
  t.after(() => host.kill('SIGKILL'));
  const id = 1;
  const written = join(d.home, 'chats', '1', 'feed.jsonl');
  await until(() => existsSync(written) && /"kind":"text"/.test(readFileSync(written, 'utf8')), 'its first words');
  await until(() => existsSync(join(d.home, 'chat-children.json')) && readFileSync(join(d.home, 'chat-children.json'), 'utf8').includes('pid'), 'its process on record');
  const { pid } = d.starts()[0];
  // Killed without a word; the agent it had started goes on.
  host.kill('SIGKILL');
  await once(host, 'exit');
  assert.equal(alive(pid), true);
  const again = d.make();
  await again.start();
  assert.equal(alive(pid), false);
  const { chat } = again.view(id);
  assert.equal(chat.state, 'stopped');
  assert.match(chat.detail, /runner started again/i);
  await d.say(id, 'recall', again);
  assert.equal(last(texts(again.view(id).feed, 'text')), 'say One\nhang | recall');
  assert.deepEqual(again.view(id).feed.map((e) => e.seq), again.view(id).feed.map((_, i) => i + 1));
});

test('a usage limit is said and shared with the tasks; another account goes on with what was asked before', async (t) => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const d = desk(t, { fake: { resetsAt } });
  const { id, session_id } = await d.begin('write a.txt one');
  d.chats.send(id, { text: 'limit' });
  const chat = await d.state(id, 'limit');
  assert.equal(chat.limited_until, new Date(resetsAt * 1000).toISOString());
  assert.equal(d.limited.get('claude2'), resetsAt * 1000);
  assert.equal(last(d.chats.view(id).feed).data.outcome, 'limit');
  assert.throws(() => d.chats.send(id, { text: 'again' }), /claude2 .*usage limit/);
  assert.throws(() => d.chats.create({ project: 'alpha', text: 'x' }), /claude2 .*usage limit/);

  d.chats.send(id, { text: 'recall', account: 'claude' });
  const on = await d.state(id, 'idle');
  assert.equal(on.account, 'claude');
  assert.notEqual(on.session_id, session_id);
  const said = last(texts(d.chats.view(id).feed, 'text'));
  assert.match(said, /files hold the work so far.*write a\.txt one.*limit.*recall$/s);
  assert.equal(last(d.starts()).configDir, null);
});

test('a session the account no longer has is started anew, with what was asked before', async (t) => {
  const d = desk(t, { quietMs: 50 });
  const { id } = await d.begin('say One');
  await until(() => !alive(d.starts()[0].pid));
  rmSync(join(d.dir, `session-${join(d.home, 'two').replace(/\W/g, '_')}-${d.starts()[0].session}`));
  await d.say(id, 'recall');
  assert.match(last(texts(d.chats.view(id).feed, 'text')), /say One.*recall$/s);
  assert.equal(last(d.starts()).resumed, false);
});

test('a CLI that does not answer, ends early or is signed out: the chat says so, and no message is lost', async (t) => {
  const mute = desk(t, { fake: { mute: true }, startMs: 300 });
  const { id } = mute.chats.create({ project: 'alpha', text: 'say One' });
  const failed = await mute.state(id, 'failed');
  assert.match(failed.detail, /did not answer/);
  assert.deepEqual(failed.queued.map((q) => q.text), ['say One']);

  const d = desk(t);
  const chat = await d.begin('say One');
  d.chats.send(chat.id, { text: 'die' });
  assert.match((await d.state(chat.id, 'failed')).detail, /Something broke inside/);
  await d.say(chat.id, 'say Back');
  assert.equal(last(texts(d.chats.view(chat.id).feed, 'text')), 'Back');
  d.chats.send(chat.id, { text: 'auth' });
  assert.match((await d.state(chat.id, 'failed')).detail, /claude2 account is signed out/);

  d.config.drivers.claude2.command = '/nowhere/claude';
  const none = d.chats.create({ project: 'alpha', text: 'say One' });
  assert.match((await d.state(none.id, 'failed')).detail, /not installed/);
});

test("the guard holds in a chat: no push to main and no merge, whatever the owner allowed", async (t) => {
  const d = desk(t);
  const before = sh(d.remote, 'rev-parse', 'main');
  const { id } = await d.begin('write a.txt one');
  await d.chats.keep(id, null, null);
  d.chats.send(id, { text: 'run git push origin HEAD:main' });
  await d.state(id, 'asking');
  d.chats.answer(id, { question: d.chats.view(id).question!.id, allow: true });
  await d.state(id, 'idle');
  assert.equal(sh(d.remote, 'rev-parse', 'main'), before);
  assert.match(last(texts(d.chats.view(id).feed, 'result')), /push only its own branch.*owner/s);
  await d.say(id, 'run gh pr merge 3');
  const said = last(texts(d.chats.view(id).feed, 'result'));
  assert.match(said, /Merging is the owner's/);
  assert.doesNotMatch(said, /submit_for_review/, 'a chat has nothing to hand in');
});

test('a new copy is set up first: the listed files, then the setup command, whose failure is told', async (t) => {
  const d = desk(t, { repo: { setup_command: 'cat .env > made.txt', copy_files: ['.env', 'missing'] } });
  writeFileSync(join(d.repo, '.git', 'info', 'exclude'), '.env\n');
  writeFileSync(join(d.repo, '.env'), 'KEY=1\n');
  const { id, worktree } = await d.begin('say One');
  assert.equal(readFileSync(join(worktree!, 'made.txt'), 'utf8'), 'KEY=1\n');
  assert.deepEqual(texts(d.chats.view(id).feed, 'note'), ['Copied .env.', 'Ran the setup command: cat .env > made.txt']);
  await d.say(id, 'say Two');
  assert.equal(texts(d.chats.view(id).feed, 'note').length, 2, 'once');

  d.config.repos.alpha.setup_command = 'echo no such package; exit 1';
  const bad = await d.begin('recall');
  assert.match(last(texts(d.chats.view(bad.id).feed, 'note')), /setup command failed.*no such package/s);
  assert.match(last(texts(d.chats.view(bad.id).feed, 'text')), /setup command.*failed.*no such package.*recall$/s);

  d.config.repos.alpha.setup_command = 'sleep 30';
  const slow = d.chats.create({ project: 'alpha', text: 'say One' });
  await until(() => /sleep 30/.test(d.chats.view(slow.id).chat.detail));
  assert.deepEqual(await d.chats.halt(slow.id), { text: 'say One', images: [] });
  await d.state(slow.id, 'stopped');
});

test('closing removes the copy and the chat; its branch stays and its number is not used again', async (t) => {
  const d = desk(t);
  const { id, worktree, branch } = await d.begin('write a.txt one');
  await d.chats.close(id);
  assert.equal(existsSync(worktree!), false);
  assert.deepEqual(d.chats.list(), []);
  assert.throws(() => d.chats.view(id), /no chat/i);
  assert.equal(sh(d.repo, 'rev-parse', '--verify', `refs/heads/${branch}`).length, 40);
  assert.equal(sh(d.repo, 'for-each-ref', 'refs/plandesk'), '');
  await until(() => !alive(d.starts()[0].pid), 'its process to end');
  const again = d.make();
  await again.start();
  assert.equal(again.create({ project: 'alpha', text: 'say One' }).id, id + 1);
});

test('pictures go to the agent and stay with the message', async (t) => {
  const d = desk(t);
  const png = Buffer.from('not really a picture').toString('base64');
  const { id } = d.chats.create({ project: 'alpha', text: 'recall', images: [{ media_type: 'image/png', data: png }] });
  await d.state(id, 'idle');
  const { feed } = d.chats.view(id);
  assert.equal(last(texts(feed, 'text')), `recall\n[image/png ${png.length}]`);
  const [name] = feed[0].data.images as string[];
  assert.equal(String(d.chats.image(id, name)), 'not really a picture');
  for (const wrong of ['../chat.json', 'x.png', '']) assert.equal(d.chats.image(id, wrong), null);
  assert.throws(() => d.chats.send(id, { text: 'x', images: [{ media_type: 'image/svg+xml' as 'image/png', data: png }] }), /PNG, JPEG, GIF or WebP/);
  assert.throws(() => d.chats.send(id, { text: 'x', images: [{ media_type: 'image/png', data: 'not base64!' }] }), /picture/);
});

test('what cannot be started is refused at once', (t) => {
  const d = desk(t);
  assert.throws(() => d.chats.create({ project: 'beta', text: 'x' }), /No repository for project "beta"/);
  assert.throws(() => d.chats.create({ project: 'alpha', text: '  ' }), /Write a message/);
  assert.throws(() => d.chats.create({ project: 'alpha', text: 'x', account: 'gpt' }), /No account "gpt"/);
  assert.throws(() => d.chats.send(9, { text: 'x' }), /no chat 9/i);
  mkdirSync(join(d.home, 'chats', '77'), { recursive: true });
  writeFileSync(join(d.home, 'chats', '77', 'chat.json'), '{broken');
  assert.doesNotThrow(() => d.make().list());
  assert.deepEqual(d.starts(), []);
});

test('a discard can be undone: of one file, and of everything, the owner’s own edits too', async (t) => {
  const d = desk(t);
  const { id, worktree } = await d.begin('write a.txt hello\nwrite b.txt there');
  const text = (file: string) => (existsSync(join(worktree!, file)) ? readFileSync(join(worktree!, file), 'utf8') : null);
  const undoLast = () => d.chats.undo(id, Number(last(d.chats.view(id).feed).data.n));
  await d.chats.discard(id, ['a.txt']);
  assert.deepEqual([text('a.txt'), text('b.txt')], [null, 'there\n']);
  await undoLast();
  assert.equal(text('a.txt'), 'hello\n');
  assert.match(last(texts(d.chats.view(id).feed, 'note')), /before you discarded something/);
  writeFileSync(join(worktree!, 'mine.txt'), 'by hand\n');
  await d.chats.discard(id, null);
  assert.deepEqual([text('a.txt'), text('b.txt'), text('mine.txt')], [null, null, null]);
  await undoLast();
  assert.deepEqual([text('a.txt'), text('b.txt'), text('mine.txt')], ['hello\n', 'there\n', 'by hand\n']);
});

test('"all" leaves alone what git ignored before and a repository inside, and says so', async (t) => {
  const d = desk(t);
  writeFileSync(join(d.repo, '.git', 'info', 'exclude'), '.env\n');
  const { id, worktree } = await d.begin('write a.txt hello\nwrite .env KEY=1');
  await d.say(id, 'say Two');
  writeFileSync(join(d.repo, '.git', 'info', 'exclude'), '');
  mkdirSync(join(worktree!, 'app'));
  sh(join(worktree!, 'app'), 'init', '-q');
  writeFileSync(join(worktree!, 'app', 'x'), 'x');
  await d.chats.discard(id, null);
  assert.deepEqual([existsSync(join(worktree!, 'a.txt')), existsSync(join(worktree!, '.env')), existsSync(join(worktree!, 'app', 'x'))], [false, true, true]);
  assert.match(last(texts(d.chats.view(id).feed, 'note')), /You discarded the changes to a\.txt\. Left as they are: \.env, app\/\./);
  await assert.rejects(d.chats.keep(id, ['app/'], null), /repository of its own/);
  writeFileSync(join(worktree!, 'b.txt'), 'b\n');
  await d.chats.keep(id, ['b.txt'], null);
});

test('keep goes to the chat’s own branch or nowhere', async (t) => {
  const d = desk(t);
  const { id, worktree, branch } = await d.begin('write a.txt hello');
  sh(worktree!, 'checkout', '-q', '--detach');
  await assert.rejects(d.chats.keep(id, null, null), new RegExp(`on no branch, not on its own, ${branch}`));
  sh(worktree!, 'checkout', '-q', '-b', 'another');
  await assert.rejects(d.chats.keep(id, null, null), /is on another, not on its own/);
  sh(worktree!, 'checkout', '-q', branch!);
  await d.chats.keep(id, null, null);
  assert.equal(sh(d.repo, 'show', `${branch}:a.txt`), 'hello');
});

/** Holds the repository's lock, as a task that fetches does. Gives the release. */
async function locked(home: string, repo: string): Promise<() => Promise<void>> {
  let release!: () => void;
  let held!: () => void;
  const has = new Promise<void>((r) => (held = r));
  const done = withRepoLock(home, repo, () => (held(), new Promise<void>((r) => (release = r))));
  await has;
  return () => (release(), done);
}

test('a stop before the next process is there: the chat rests, and nothing is started', async (t) => {
  const d = desk(t);
  const { id } = await d.begin('write a.txt hello');
  const free = await locked(d.home, d.repo);
  d.chats.send(id, { text: 'say Two', model: 'opus' });
  // It waits for the repository now.
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(await d.chats.halt(id), { text: 'say Two', images: [] });
  await free();
  await d.chats.keep(id, null, null);
  assert.equal(d.chats.view(id).chat.state, 'stopped');
  assert.equal(d.starts().length, 1);
  await d.say(id, 'say Three');
  assert.equal(last(texts(d.chats.view(id).feed, 'text')), 'Three');
});

test('a chat that goes on waits for nobody else’s work in the repository', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'hang' });
  await d.state(id, 'working');
  await until(() => texts(d.chats.view(id).feed, 'you').length, 'the agent to read it');
  const free = await locked(d.home, d.repo);
  try {
    d.chats.send(id, { text: 'say Now', now: true });
    await until(() => texts(d.chats.view(id).feed, 'text').includes('Now'), 'the answer', 4000);
  } finally {
    await free();
  }
});

test('a setup that was stopped runs again with the next message, until it has run', async (t) => {
  const go = join(tmp('go'), 'go');
  const d = desk(t, { repo: { setup_command: `test -f ${go} || sleep 30; echo x >> set-up.txt` } });
  const { id } = d.chats.create({ project: 'alpha', text: 'say One' });
  await until(() => /Setting up/.test(d.chats.view(id).chat.detail));
  await d.chats.halt(id);
  await d.state(id, 'stopped');
  writeFileSync(go, '');
  await d.say(id, 'say Two');
  const { worktree } = d.chats.view(id).chat;
  assert.equal(readFileSync(join(worktree!, 'set-up.txt'), 'utf8'), 'x\n');
  await d.say(id, 'say Three');
  assert.equal(readFileSync(join(worktree!, 'set-up.txt'), 'utf8'), 'x\n', 'once');

  // Stopped while the copy itself was made.
  const free = await locked(d.home, d.repo);
  const other = d.chats.create({ project: 'alpha', text: 'say One' });
  await d.chats.halt(other.id);
  await free();
  const { worktree: second } = await d.say(other.id, 'say Two');
  assert.equal(readFileSync(join(second!, 'set-up.txt'), 'utf8'), 'x\n');
});

test('a listed file that git does not ignore is not copied: keeping all would commit it', async (t) => {
  const d = desk(t, { repo: { copy_files: ['.env', 'README.md', 'missing'] } });
  writeFileSync(join(d.repo, '.env'), 'KEY=1\n');
  const { id, worktree } = await d.begin('write a.txt hello');
  assert.equal(existsSync(join(worktree!, '.env')), false);
  assert.match(texts(d.chats.view(id).feed, 'note').join(), /^Not copied: \.env\. Git does not ignore it.*\.gitignore/);
});

test('what the agent left running in the background ends with its process', async (t) => {
  const d = desk(t, { quietMs: 300 });
  const { id } = d.chats.create({ project: 'alpha', text: 'run sleep 300 > /dev/null 2>&1 & echo $! > pid.txt' });
  await d.state(id, 'asking');
  d.chats.answer(id, { question: d.chats.view(id).question!.id, allow: true });
  const { worktree } = await d.state(id, 'idle');
  const pid = Number(readFileSync(join(worktree!, 'pid.txt'), 'utf8'));
  assert.equal(alive(pid), true);
  await until(() => !alive(d.starts()[0].pid), 'the quiet process to end');
  await until(() => !alive(pid), 'what it started to end', 5000);
});

test('a chat of a folder that was cloned again goes on in a new copy, says where its old files are and tells the agent', async (t) => {
  const d = desk(t);
  const { id, worktree, branch } = await d.begin('write a.txt one');
  await d.chats.keep(id, null, null);
  sh(worktree!, 'push', '-q', 'origin', branch!);
  await d.say(id, 'write b.txt two');
  const [first] = d.starts();
  rmSync(d.repo, { recursive: true });
  sh(tmp('cwd'), 'clone', '-q', d.remote, d.repo);

  for (const refused of [() => d.chats.keep(id, null, null), () => d.chats.discard(id, null), () => d.chats.undo(id, 1)]) {
    await assert.rejects(refused(), { message: "This chat's copy belongs to a folder that is gone. Send a message: the chat goes on in a new copy." });
  }
  assert.equal(readFileSync(join(worktree!, 'b.txt'), 'utf8'), 'two\n');

  // Its process is still there, in the old copy.
  await d.say(id, 'recall');
  const chat = d.chats.list()[0];
  const place = join(d.home, 'set-aside', `alpha-${new Date().toISOString().slice(0, 10)}`, `chat-${id}`);
  assert.equal(readFileSync(join(place, 'b.txt'), 'utf8'), 'two\n');
  assert.deepEqual([chat.worktree, chat.branch], [worktree, branch]);
  assert.equal(readFileSync(join(worktree!, 'a.txt'), 'utf8'), 'one\n', 'what is on the remote is there');
  assert.equal(existsSync(join(worktree!, 'b.txt')), false);
  assert.equal(alive(first.pid), false);
  const { feed } = d.chats.view(id);
  assert.ok(last(texts(feed, 'note')).includes(place));
  assert.match(last(texts(feed, 'text')), new RegExp(`From Plan desk: .*new copy.*${place}`));
  await assert.rejects(d.chats.undo(id, 1), /nothing to go back to/);
  await d.say(id, 'write c.txt three');
  await d.chats.keep(id, null, null);
});

test('a chat of a folder that was cloned again can be closed; one whose folder is not there says so', async (t) => {
  const d = desk(t);
  const { id, worktree } = await d.begin('write a.txt one');
  const other = await d.begin('write b.txt two');
  renameSync(d.repo, `${d.repo}-away`);
  await assert.rejects(d.chats.close(id), { message: 'The folder of alpha is not on this Mac.' });
  assert.equal(readFileSync(join(worktree!, 'a.txt'), 'utf8'), 'one\n');
  sh(tmp('cwd'), 'clone', '-q', d.remote, d.repo);
  await d.chats.close(id);
  assert.deepEqual(d.chats.list().map((c) => c.id), [other.id]);
  assert.equal(existsSync(worktree!), false);
});

/** How the account's tool servers are, from now on. */
const servers = (d: ReturnType<typeof desk>, said: object) => writeFileSync(join(d.dir, 'servers.json'), JSON.stringify(said));
const notes = (d: ReturnType<typeof desk>, id: number) => d.chats.view(id).feed.filter((e) => e.kind === 'note').map((e) => String(e.data.text));
/** What the agent was given last, with what Plan desk told it along. */
async function heard(d: ReturnType<typeof desk>, id: number): Promise<string> {
  await d.say(id, 'recall');
  return last(texts(d.chats.view(id).feed, 'text'));
}

test('an account that is not signed in to Plan desk: the chat says so first, and the agent knows before it reads', async (t) => {
  const d = desk(t);
  servers(d, { pm: 'needs-auth', 'plandesk-chat': 'connected' });
  const { id } = await d.begin('recall');
  const { feed, chat } = d.chats.view(id);
  assert.deepEqual(kinds(feed).slice(0, 2), ['note', 'you'], 'before the message, not after the answer');
  const command = `CLAUDE_CONFIG_DIR=${join(d.home, 'two')} ${d.config.drivers.claude2.command} mcp login pm`;
  assert.equal(feed[0].data.command, command);
  assert.ok(String(feed[0].data.text).includes('claude2 account is not signed in to Plan desk') && String(feed[0].data.text).endsWith(command), String(feed[0].data.text));
  assert.equal(chat.desk, 'signed-out');
  const first = last(texts(feed, 'text'));
  assert.match(first, /^\[From Plan desk: You cannot see or change Plan desk's tasks in this chat[^\]]*\]\n\nrecall$/);

  // Said once. Each message looks again.
  await d.say(id, 'say Hello.');
  assert.equal(notes(d, id).length, 1);

  servers(d, { pm: 'connected', 'plandesk-chat': 'connected' });
  assert.match(await heard(d, id), /\[From Plan desk: You have Plan desk's tools now[^\]]*\]\n\nrecall$/);
  assert.deepEqual(notes(d, id).slice(1), ['The claude2 account is connected to Plan desk now.']);
  assert.equal(d.chats.view(id).chat.desk, 'connected');
  assert.equal(d.starts().length, 1, 'in the same process: what the agent left running there goes on');
  assert.deepEqual(d.found, [['claude2', 'signed-out'], ['claude2', 'signed-out'], ['claude2', 'connected']], 'each look is told on, for what the app says of the account');
});

test('an account that does not know Plan desk, and a Plan desk that does not answer, have words of their own', async (t) => {
  const d = desk(t);
  d.config.server = 'https://desk.example/';
  servers(d, { 'plandesk-chat': 'connected' });
  const a = await d.begin('say Hi.');
  assert.equal(a.desk, 'missing');
  assert.match(notes(d, a.id)[0], /does not know Plan desk yet.* mcp add --transport http --scope user pm https:\/\/desk\.example\/mcp && .* mcp login pm$/);
  servers(d, { pm: 'failed', 'plandesk-chat': 'connected' });
  await d.say(a.id, 'say Hi again.');
  assert.equal(notes(d, a.id).length, 2, 'it is another reason now');
  assert.match(notes(d, a.id)[1], /could not reach Plan desk.* mcp list$/);
});

test('a server that is still connecting is waited for; a CLI that cannot say it holds nothing up', async (t) => {
  const d = desk(t);
  servers(d, [{ pm: 'pending' }, { pm: 'pending' }, { pm: 'connected' }]);
  const a = await d.begin('recall');
  assert.deepEqual([a.desk, notes(d, a.id)], ['connected', []]);

  const old = desk(t, { fake: { old: true } });
  servers(old, { pm: 'needs-auth' });
  const b = await old.begin('recall');
  assert.equal(last(texts(old.chats.view(b.id).feed, 'text')), 'recall', 'it was not known before the message');
  assert.equal(notes(old, b.id).length, 1, 'the turn itself said it');
  assert.match(await heard(old, b.id), /You cannot see or change Plan desk's tasks/);
});

test('an agent at work is not kept waiting for it: the message after that looks again', async (t) => {
  const d = desk(t);
  servers(d, { pm: 'needs-auth' });
  const { id } = d.chats.create({ project: 'alpha', text: 'hang' });
  await until(() => d.chats.view(id).feed.some((e) => e.kind === 'you'), 'the agent to read it');
  servers(d, { pm: 'connected' });
  d.chats.send(id, { text: 'say Corrected.' });
  await d.state(id, 'idle');
  assert.deepEqual([texts(d.chats.view(id).feed, 'text'), d.chats.view(id).chat.desk], [['Corrected.'], 'signed-out']);
  await d.say(id, 'say Hi.');
  assert.equal(d.chats.view(id).chat.desk, 'connected');
});

for (const lingers of [0, 900]) {
  test(`a stop while it is looked at whether the tasks are there, and a message right after it; the process ends ${lingers ? 'slowly' : 'at once'}`, async (t) => {
    const d = desk(t, { fake: { lingers } });
    servers(d, { pm: 'pending' });
    const { id } = d.chats.create({ project: 'alpha', text: 'say Hi.' });
    await until(() => d.starts().length === 1, 'the process to start');
    await new Promise((r) => setTimeout(r, 300));
    const at = Date.now();
    assert.equal((await d.chats.halt(id))?.text, 'say Hi.');
    servers(d, { pm: 'connected' });
    d.chats.send(id, { text: 'say Hello.' });
    await d.state(id, 'idle');
    assert.ok(Date.now() - at < 4000, 'it did not wait for the end of the look');
    const { feed } = d.chats.view(id);
    assert.deepEqual([texts(feed, 'text'), feed.filter((e) => e.kind === 'turn').map((e) => e.data.outcome)], [['Hello.'], ['ok']], 'nothing failed, and nothing was lost');
    assert.equal(d.starts().length, 2);
  });
}

test('what was still looked up for one account is not said of the next', async (t) => {
  const d = desk(t);
  servers(d, { pm: 'needs-auth' });
  const { id } = await d.begin('say Hi.');
  servers(d, [{ pm: 'pending' }, { pm: 'pending' }, { pm: 'pending' }, { pm: 'pending' }, { pm: 'needs-auth' }]);
  d.chats.send(id, { text: 'say Two.' });
  await new Promise((r) => setTimeout(r, 300));
  await d.chats.halt(id);
  servers(d, { pm: 'connected' });
  d.chats.send(id, { text: 'recall', account: 'claude' });
  await d.state(id, 'idle');
  assert.equal(notes(d, id).length, 1, notes(d, id).join('\n'));
  assert.equal(d.chats.view(id).chat.desk, 'connected');
  assert.doesNotMatch(last(texts(d.chats.view(id).feed, 'text')), /You cannot see or change/);
});

test('a message that waited goes to another account without what was true of the first', async (t) => {
  const d = desk(t);
  // The sign-in runs out between two turns.
  servers(d, [{ pm: 'connected' }, { pm: 'connected' }, { pm: 'needs-auth' }]);
  const { id } = await d.begin('say Hi.');
  d.chats.send(id, { text: 'run true' });
  await d.state(id, 'asking');
  d.chats.send(id, { text: 'recall' });
  await until(() => d.chats.view(id).chat.queued.some((q) => q.told.length), 'the correction to be given to the process');
  process.kill(d.starts()[0].pid, 'SIGKILL');
  await d.state(id, 'failed');
  servers(d, { pm: 'connected' });
  d.chats.send(id, { text: '', account: 'claude' });
  await d.state(id, 'idle');
  const read = last(texts(d.chats.view(id).feed, 'text'));
  assert.match(read, /recall/);
  assert.doesNotMatch(read, /You cannot see or change/);
});

test('a Plan desk that leaves the question open for five seconds counts as one that does not answer', async (t) => {
  const d = desk(t);
  servers(d, { pm: 'pending' });
  const { id } = d.chats.create({ project: 'alpha', text: 'recall' });
  await until(() => d.chats.view(id).chat.state === 'idle', 'its answer', 15_000);
  assert.equal(d.chats.view(id).chat.desk, 'failed');
  assert.match(notes(d, id)[0], /could not reach Plan desk/);
  assert.match(last(texts(d.chats.view(id).feed, 'text')), /You cannot see or change/);
});

test('another account is looked at for itself', async (t) => {
  const d = desk(t);
  servers(d, { pm: 'needs-auth' });
  const { id } = await d.begin('say Hi.');
  d.chats.send(id, { text: 'say Hi.', account: 'claude' });
  await d.state(id, 'idle');
  assert.deepEqual(notes(d, id).map((n) => n.split(' ')[1]), ['claude2', 'claude']);
  assert.match(notes(d, id)[1], / env -u CLAUDE_CONFIG_DIR .* mcp login pm$/);
});

test('the agent closes tasks only while it is at work; the chat keeps what came of it, and the agent hears what was reopened', async (t) => {
  const d = desk(t);
  const { id } = d.chats.create({ project: 'alpha', text: 'hang' });
  await until(() => d.chats.view(id).feed.some((e) => e.kind === 'you'), 'the agent to read it');
  const asked = [{ id: 26, finished: true, why: 'It is live.' }];
  const closed = await d.chats.closeTasks(id, asked);
  assert.deepEqual([d.toClose, closed.map((x) => x.status)], [asked, ['done']]);
  const { feed, told } = d.chats.view(id);
  assert.deepEqual([feed.at(-1)!.kind, feed.at(-1)!.data], ['closed', { tasks: closed }]);
  assert.match(told, /mcp__plandesk-chat__close_tasks/);
  assert.match(told, /set_priority, set_hold/);
  await d.chats.halt(id);
  await d.state(id, 'stopped');
  await assert.rejects(d.chats.closeTasks(id, asked), /not at work/);
  assert.equal(d.toClose.length, 1);

  d.chats.reopened(id, [26]);
  assert.deepEqual(d.chats.view(id).feed.at(-1)!.data, { text: 'You reopened #26.', reopened: [26] });
  assert.match(await heard(d, id), /\[From Plan desk: The owner reopened task #26: leave it open\.\]/);
  d.chats.reopened(id, [22, 24, 25]);
  assert.equal(last(notes(d, id)), 'You reopened #22, #24 and #25.');
});
