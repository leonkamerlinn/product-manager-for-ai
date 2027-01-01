// A Plan desk to try the app against: a real server with an example project, a repository with a
// remote, and a runner whose `claude` is the stand-in from the runner's own tests. Nothing in it
// reaches the internet or an account.
//
//   node apps/desktop/tests/support/desk.ts [port] [password]     stays until it is stopped
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { login } from '../../../../runner/auth.ts';
import { defaultConfig, saveConfig } from '../../../../runner/config.ts';
import { startServer } from '../../../../server/app.ts';
import { fakeGh, type FakeGh } from '../../../../tests/support/fake-gh.ts';
import { commit, isolateGit, makeRepoWithRemote, sh, tmp } from '../../../../tests/support/git.ts';
import { until } from '../../../../tests/support/runner.ts';

const ROOT = join(import.meta.dirname, '../../../..');

/** One `claude` for both ways the runner starts it: a task's run, and a chat. */
function fakeClaude(dir: string): string {
  const path = join(dir, 'claude');
  const node = `exec "${process.execPath}" --disable-warning=ExperimentalWarning "${ROOT}/tests/support`;
  writeFileSync(path, `#!/bin/sh\ncase " $* " in *" --input-format "*) ${node}/fake-chat.ts" "$@" ;; *) ${node}/fake-claude.ts" "$@" ;; esac\n`);
  chmodSync(path, 0o755);
  return path;
}

const PLAN = `### Goal

Signing in on an iPhone returns to the login page. Safari drops the session cookie.

### Steps

1. Set \`SameSite=Lax\` and \`Secure\` on the session cookie in \`src/session.ts\`.
2. Keep the session for 30 days, counted from the last visit.
3. Add a test that signs in and follows the redirect.

### Risks

People who are signed in now sign in once more.`;

const FILES: Record<string, string> = {
  'src/session.ts': `import { randomUUID } from 'node:crypto';

export interface Session {
  id: string;
  user: string;
}

const open = new Map<string, Session>();

/** Starts a session and gives its cookie. */
export function startSession(user: string): string {
  const session = { id: randomUUID(), user };
  open.set(session.id, session);
  return \`sid=\${session.id}; Path=/; HttpOnly; SameSite=Strict\`;
}

export function userOf(cookie: string | undefined): string | null {
  const id = /sid=([^;]+)/.exec(cookie ?? '')?.[1];
  return (id && open.get(id)?.user) || null;
}
`,
  'src/login.ts': `import { startSession } from './session.ts';

export function login(user: string, password: string) {
  if (password !== 'secret') return { status: 401, cookie: null };
  return { status: 302, cookie: startSession(user) };
}
`,
  'test/login.test.ts': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../src/login.ts';

test('a wrong password is refused', () => {
  assert.equal(login('ana', 'nope').status, 401);
});
`,
  'package.json': `${JSON.stringify({ name: 'shop', type: 'module', scripts: { dev: 'node dev.mjs', test: 'node --test' } }, null, 2)}\n`,
  'dev.mjs': `import { createServer } from 'node:http';
const page = '<!doctype html><title>Shop</title><body style="font:16px sans-serif"><h1>Shop</h1><p>The example app is running.</p>';
const server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page));
server.listen(0, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:' + server.address().port));
`,
  '.gitignore': '.env\nnode_modules/\n',
};

export interface Desk {
  url: string;
  /** The server's folder, with its database. */
  data: string;
  /** The runner's folder. */
  home: string;
  repo: string;
  remote: string;
  tasks: { plan: number; review: number; draft: number };
  /** The stand-in for GitHub; its folder is the first on the PATH of `env`. */
  gh: FakeGh;
  /** The folder that the projects of `onGitHub` and `local` are in. */
  code: string;
  /** What the app and the runner are started with. */
  env: Record<string, string>;
  /** What Claude answers when it is asked how a project starts, from now on (tests/support/fake-claude.ts). */
  claudeSays(answers: object[]): void;
  /** How the tool servers of a chat's agent are from now on, by name (tests/support/fake-chat.ts). */
  chatServers(said: Record<string, string>): void;
  /** What it was asked since. */
  asked(): { prompt: string; cwd: string }[];
  api(method: string, path: string, body?: unknown): Promise<any>;
  stopRunner(): Promise<void>;
  stopServer(): Promise<unknown>;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

const form = (fields: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(fields), redirect: 'manual' as const });

/** The owner at the browser: reads the page that asks, gives the password, allows it. */
async function allow(server: string, password: string, url: string): Promise<void> {
  const page = await (await fetch(url)).text();
  const request = /name="request" value="([^"]+)"/.exec(page)![1];
  const answered = await fetch(`${server}/oauth/approve`, form({ request, password, decision: 'allow' }));
  await fetch(answered.headers.get('location')!);
}

/** With a `password` it is a Plan desk on the internet as the owner has one: nobody is let in without
 * signing in, the runner neither. A task's stand-in agent then only works until it is stopped.
 * `onGitHub`: more projects, each cloned from a repository of its name; `local`: with no remote.
 * `bare`: like these, and nobody said how they start; each gets the files given.
 * `elsewhere`: known to Plan desk, and never on this Mac. */
export async function startDesk(o: { port?: number; runner?: boolean; password?: string; onGitHub?: string[]; local?: string[]; bare?: Record<string, Record<string, string>>; elsewhere?: string[] } = {}): Promise<Desk> {
  isolateGit();
  const { repo, remote } = makeRepoWithRemote();
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(join(repo, file, '..'), { recursive: true });
    commit(repo, file, text);
  }
  sh(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(join(repo, '.env'), 'KEY=example\n');

  const ghDir = tmp('gh');
  const gh = fakeGh(ghDir);
  const preview = tmp('preview');
  const env = { ...gh.ssh, PATH: `${ghDir}:${process.env.PATH}`, FAKE_PREVIEW: preview };
  const code = tmp('code');
  const more: Record<string, { path: string; test_command?: string; dev_command?: string }> = {};
  for (const name of [...(o.onGitHub ?? []), ...(o.local ?? []), ...Object.keys(o.bare ?? {})]) {
    const path = join(code, name);
    sh(code, 'init', '-q', '-b', 'main', path);
    commit(path, 'README.md', `# ${name}\n`);
    if (o.onGitHub?.includes(name)) {
      gh.repository(`someone/${name}`, { from: path });
      sh(path, 'remote', 'add', 'origin', `git@github.com:someone/${name}.git`);
      sh(path, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    }
    for (const [file, text] of Object.entries(o.bare?.[name] ?? {})) commit(path, file, text);
    more[name] = o.bare?.[name] ? { path } : { path, test_command: `test ${name}`, dev_command: `start ${name}` };
  }

  const dataDir = tmp('data');
  const helper = async () => ({ text: 'stub' });
  // With a password, the example is written to a Plan desk without one first, at another address.
  let server = await startServer({ dataDir, port: o.password ? 0 : (o.port ?? 0), helper });
  const portOf = () => (server.address() as AddressInfo).port;
  let url = `http://127.0.0.1:${portOf()}`;
  const stopServer = () => {
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  };
  let cookie = '';
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  };

  const client = new Client({ name: 'example', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
  const tool = async (name: string, args: Record<string, unknown>) => {
    const said = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    if (said.isError) throw new Error(`${name}: ${said.content[0]?.text}`);
  };
  for (const name of ['shop', ...(o.elsewhere ?? [])]) await tool('register_project', { name });
  const make = async (title: string, body: string, kind = 'issue', released = true) => (await api('POST', '/api/tasks', { project: 'shop', kind, title, body, released })).id as number;

  const plan = await make('Login page loops on iPhone', 'After signing in, Safari goes back to the login page. Chrome is fine.');
  await tool('claim_task', { task_id: plan });
  await tool('submit_plan', { task_id: plan, plan: PLAN, questions: [{ text: 'How long should a session last?', options: ['30 days', '7 days'], recommendation: '30 days: people sign in on their own phones.' }] });

  const review = await make('Show the delivery date in the cart', 'People ask for it by email.', 'feature');
  await tool('claim_task', { task_id: review });
  await tool('submit_plan', { task_id: review, plan: '1. Read the date from the order.\n2. Show it under the total.', questions: [] });
  const { hash } = await api('GET', `/api/tasks/${review}/preview?kind=accept`);
  await api('POST', `/api/tasks/${review}/send`, { kind: 'accept', hash });
  await tool('start_implementation', { task_id: review, branch: `pm/${review}-delivery-date` });
  await tool('submit_for_review', { task_id: review, summary: 'The cart shows the delivery date.', test_steps: [{ action: 'Open the cart', expected: 'The date is under the total' }], branch: `pm/${review}-delivery-date` });
  // It was planned by hand here: with an account it is the runner's.
  await api('PUT', `/api/tasks/${plan}/execution`, { agent_profile: 'claude2' });
  const draft = await make('Faster search', 'Search takes 4 seconds with 20 000 products.', 'feature', false);
  await client.close();

  if (o.password) {
    const port = o.port || (await freePort());
    await stopServer();
    url = `http://127.0.0.1:${port}`;
    server = await startServer({ dataDir, port, publicUrl: url, ownerPassword: o.password, helper });
    cookie = (await fetch(`${url}/login`, form({ password: o.password, next: '/' }))).headers.get('set-cookie')!.split(';')[0];
  }

  const home = tmp('home');
  const bin = tmp('bin');
  const command = fakeClaude(bin);
  const driver = { ...defaultConfig().drivers.claude, command };
  saveConfig(home, {
    ...defaultConfig(),
    server: url,
    default_profile: 'claude2',
    drivers: { claude: driver, claude2: { ...driver, config_dir: join(bin, 'two') } },
    repos: { shop: { path: repo, test_command: 'npm test', dev_command: 'npm run dev' }, ...more },
  });
  if (o.password) await login({ server: url, home, open: (page) => void allow(url, o.password!, page), log: () => {} });
  let runner: ChildProcess | null = null;
  if (o.runner !== false) {
    runner = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'runner/index.ts'), 'run'], {
      env: {
        ...process.env,
        ...env,
        PLANDESK_HOME: home,
        PLANDESK_CAFFEINATE: '0',
        FAKE_CHAT: JSON.stringify({ dir: bin }),
        FAKE_CLAUDE: JSON.stringify({ server: url, record: join(bin, 'starts.jsonl'), mode: o.password ? 'hang' : 'work' }),
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    // Plan desk knows the projects only when the runner has told it of them.
    await until(async () => {
      const known = ((await api('GET', '/api/projects')) as { name: string }[]).map((p) => p.name);
      return Object.keys(more).every((name) => known.includes(name));
    }, 'the runner to say what it serves');
  }
  const stopRunner = async () => {
    if (!runner || runner.exitCode !== null) return;
    const ended = new Promise((r) => runner!.once('exit', r));
    runner.kill('SIGTERM');
    await ended;
  };
  return {
    url,
    data: dataDir,
    home,
    repo,
    remote,
    gh,
    code,
    env,
    claudeSays(answers) {
      writeFileSync(join(preview, 'answers.json'), JSON.stringify(answers));
      writeFileSync(join(preview, 'asked.jsonl'), '');
    },
    chatServers: (said) => writeFileSync(join(bin, 'servers.json'), JSON.stringify(said)),
    asked: () => readFileSync(join(preview, 'asked.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    tasks: { plan, review, draft },
    api,
    stopRunner,
    stopServer: () => stopServer(),
    async stop() {
      await stopRunner();
      await stopServer();
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const desk = await startDesk({ port: Number(process.argv[2] ?? 0), password: process.argv[3] });
  console.log(JSON.stringify({ url: desk.url, home: desk.home, repo: desk.repo, tasks: desk.tasks }));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void desk.stop().then(() => process.exit(0)));
}
