// A Plan desk to try the app against: a real server with an example project, a repository with a
// remote, and a runner whose `claude` is the stand-in from the runner's own tests. Nothing in it
// reaches the internet or an account.
//
//   node apps/desktop/tests/support/desk.ts [port]     stays until it is stopped
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { defaultConfig, saveConfig } from '../../../../runner/config.ts';
import { startServer } from '../../../../server/app.ts';
import { commit, isolateGit, makeRepoWithRemote, sh, tmp } from '../../../../tests/support/git.ts';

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
  /** The runner's folder. */
  home: string;
  repo: string;
  remote: string;
  tasks: { plan: number; review: number; draft: number };
  api(method: string, path: string, body?: unknown): Promise<any>;
  stopRunner(): Promise<void>;
  stop(): Promise<void>;
}

export async function startDesk(o: { port?: number; runner?: boolean } = {}): Promise<Desk> {
  isolateGit();
  const { repo, remote } = makeRepoWithRemote();
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(join(repo, file, '..'), { recursive: true });
    commit(repo, file, text);
  }
  sh(repo, 'push', '-q', 'origin', 'main');
  writeFileSync(join(repo, '.env'), 'KEY=example\n');

  const server = await startServer({ dataDir: tmp('data'), port: o.port ?? 0, helper: async () => ({ text: 'stub' }) });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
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
  await tool('register_project', { name: 'shop' });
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
  const draft = await make('Faster search', 'Search takes 4 seconds with 20 000 products.', 'feature', false);
  await client.close();

  const home = tmp('home');
  const bin = tmp('bin');
  const command = fakeClaude(bin);
  const driver = { ...defaultConfig().drivers.claude, command };
  saveConfig(home, {
    ...defaultConfig(),
    server: url,
    default_profile: 'claude2',
    drivers: { claude: driver, claude2: { ...driver, config_dir: join(bin, 'two') } },
    repos: { shop: { path: repo, test_command: 'npm test', dev_command: 'npm run dev' } },
  });
  let runner: ChildProcess | null = null;
  if (o.runner !== false) {
    runner = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'runner/index.ts'), 'run'], {
      env: {
        ...process.env,
        PLANDESK_HOME: home,
        PLANDESK_CAFFEINATE: '0',
        FAKE_CHAT: JSON.stringify({ dir: bin }),
        FAKE_CLAUDE: JSON.stringify({ server: url, record: join(bin, 'starts.jsonl'), mode: 'work' }),
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
  const stopRunner = async () => {
    if (!runner || runner.exitCode !== null) return;
    const ended = new Promise((r) => runner!.once('exit', r));
    runner.kill('SIGTERM');
    await ended;
  };
  return {
    url,
    home,
    repo,
    remote,
    tasks: { plan, review, draft },
    api,
    stopRunner,
    async stop() {
      await stopRunner();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const desk = await startDesk({ port: Number(process.argv[2] ?? 0) });
  console.log(JSON.stringify({ url: desk.url, home: desk.home, repo: desk.repo, tasks: desk.tasks }));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void desk.stop().then(() => process.exit(0)));
}
