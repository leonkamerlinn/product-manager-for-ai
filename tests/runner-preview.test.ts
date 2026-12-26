// What Claude is asked when it sets up a project's Preview, what it may read, and what of its
// answer is taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultConfig, saveConfig } from '../runner/config.ts';
import { howItStarts, type Tried } from '../runner/preview.ts';
import { tmp } from './support/git.ts';
import { fakeClaudeCommand, until } from './support/runner.ts';

// The owner's shell finds node and nothing else, so nothing of this Mac's own is asked.
const tools = tmp('tools');
symlinkSync(process.execPath, join(tools, 'node'));
process.env.SHELL = join(tools, 'shell');
writeFileSync(process.env.SHELL, `#!/bin/sh\necho "PATH=${tools}"\n`, { mode: 0o755 });

const INDEX = join(import.meta.dirname, '..', 'runner', 'index.ts');
const FAR = 'postgres://shop:hunter2-secret@db.example.com:5432/shop';
const GOOD = { summary: 'Starts the shop.', command: 'npm run dev', address: 'http://localhost:4200' };

interface Asked {
  args: string[];
  prompt: string;
  cwd: string;
  configDir: string | null;
  pid: number;
}

/** A project in a folder that is called like an agent's copy, and a Claude that gives these answers. */
function project(answers: object[], files: Record<string, string> = {}) {
  const folder = join(tmp('copies'), 'chat-3');
  for (const [path, text] of Object.entries({ 'package.json': '{}', ...files })) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  const fake = tmp('fake');
  writeFileSync(join(fake, 'answers.json'), JSON.stringify(answers));
  process.env.FAKE_PREVIEW = fake;
  const driver = { ...defaultConfig().drivers.claude, command: fakeClaudeCommand(tmp('bin')), config_dir: join(fake, 'account') };
  return {
    folder,
    fake,
    driver,
    ask: (tried: Tried | null = null, more: object = {}) => howItStarts(driver, { project: 'my-shop', folder, tried, ...more }),
    asked: () => (existsSync(join(fake, 'asked.jsonl')) ? readFileSync(join(fake, 'asked.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Asked) : []),
  };
}
const after = (args: string[], name: string) => args[args.indexOf(name) + 1];

test('Claude is asked in the project’s folder, with the account given, and can only read', async () => {
  const p = project([{ ...GOOD, creates: ['a local database "my_shop"'] }]);
  assert.deepEqual(await p.ask(), { found: true, reason: '', creates: ['a local database "my_shop"'], ...GOOD });
  const [{ args, cwd, configDir }] = p.asked();
  assert.equal(cwd.endsWith('/chat-3'), true);
  assert.equal(configDir, join(p.fake, 'account'));
  assert.equal(after(args, '--tools'), 'Read,Glob,Grep');
  assert.equal(after(args, '--permission-mode'), 'dontAsk');
  assert.equal(after(args, '--setting-sources'), '');
  assert.equal(after(args, '--mcp-config'), '{"mcpServers":{}}');
  assert.equal(after(args, '--model'), 'sonnet');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  // With it, files outside the folder could be read too.
  assert.ok(!args.some((a) => /allowed-?tools/i.test(a)));
});

test('files that say they hold secrets are refused to it by name, and the examples are not', async () => {
  const p = project([GOOD], { '.env': 'A=1', 'apps/api/.env.staging': 'A=1', 'apps/api/.env.example': 'A=', 'config/secrets.yml': 'a: 1', 'app/[slug]/server.key': 'x', 'dist/.env.prod': 'A=1', 'build/secrets.yml': 'a: 1', 'src/index.ts': '' });
  await p.ask();
  const { deny } = (JSON.parse(after(p.asked()[0].args, '--settings')) as { permissions: { deny: string[] } }).permissions;
  for (const file of ['.env', '.env.local', '*.pem', '.git/**', 'apps/api/.env.staging', 'config/secrets.yml', 'app/\\[slug\\]/server.key', 'dist/.env.prod', 'build/secrets.yml', '*.env', '.env.prod']) assert.ok(deny.includes(`Read(**/${file})`), file);
  assert.ok(!deny.some((d) => /example|index\.ts/.test(d)));
});

test('it is told the project’s name, what is on this Mac, and which variables lead elsewhere, never what they hold', async () => {
  const p = project([GOOD], { '.env': `DATABASE_URL=${FAR}\nPORT=1` });
  await p.ask();
  const { prompt } = p.asked()[0];
  assert.match(prompt, /The project is called "my-shop"/);
  assert.match(prompt, /called "my_shop"/, 'the database, whatever the folder is called');
  assert.doesNotMatch(prompt, /chat.3/);
  assert.match(prompt, /On this Mac: .*\bnode \d+\.\d+/);
  assert.match(prompt, /Postgres/);
  assert.match(prompt, /`export`[^\n]*DATABASE_URL/);
  assert.doesNotMatch(JSON.stringify(p.asked()), /hunter2|db\.example\.com/);
  assert.doesNotMatch(prompt, /did not work/);
});

test('after a failure it gets the command, what happened and the end of the output, without what is secret', async () => {
  const p = project([GOOD, { found: false, reason: 'The API needs Node 26. Install it.' }], { '.env': 'API_KEY=abcdef123456' });
  const tried = { command: 'npm run old', address: 'http://localhost:3000', happened: 'It ended with exit code 1 before its page was there.', output: `${'x'.repeat(9000)}\nkey abcdef123456\n${FAR}\nError: no such script`, last: false };
  await p.ask(tried);
  const { prompt } = p.asked()[0];
  for (const part of ['npm run old', 'http://localhost:3000', 'exit code 1', 'Error: no such script', 'did not work']) assert.ok(prompt.includes(part), part);
  assert.doesNotMatch(prompt, /abcdef123456|hunter2/);
  assert.ok(!prompt.includes('x'.repeat(6001)), 'only the end of it');
  // The third time it only says what is wrong.
  const said = await p.ask({ ...tried, last: true });
  assert.equal(said.reason, 'The API needs Node 26. Install it.');
  assert.match(p.asked()[1].prompt, /three times/);
});

test('an answer that cannot be used is said, not shown as a command', async () => {
  const no = async (answer: object, why: RegExp, more: object = {}) => assert.rejects(project([answer]).ask(null, more), (e: Error) => why.test(e.message) && !/--model|mcpServers/.test(e.message));
  await no({ ...GOOD, address: 'https://example.com' }, /^Claude's answer could not be used: its page \(https:\/\/example\.com\) is not on this Mac\.$/);
  await no({ ...GOOD, command: '  ' }, /^Claude's answer could not be used: it gave no command\.$/);
  await no({ text: 'I would start it with npm.' }, /^Claude's answer could not be used: it did not fill in the form\.$/);
  await no({ error: 'This login reached its time limit.' }, /^Claude could not read the project: This login reached its time limit\.$/);
  await no({ wait: true }, /^Claude took longer than 1 second\.$/, { timeoutMs: 1000 });
  assert.equal((await project([{ ...GOOD, address: 'http://0.0.0.0:3000' }]).ask()).address, 'http://localhost:3000', 'every address of this Mac is no place to go to');
  assert.deepEqual(await project([{ found: false, reason: 'There is no code yet.', command: 'left over' }]).ask(), { found: false, summary: '', creates: [], command: '', address: '', reason: 'There is no code yet.' });
});

function run(home: string, args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', INDEX, ...args], { env: { ...process.env, PLANDESK_HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const got = { out: '', err: '' };
  child.stdout.on('data', (c: Buffer) => (got.out += c));
  child.stderr.on('data', (c: Buffer) => (got.err += c));
  return { child, ended: new Promise<{ code: number | null; out: string; err: string }>((done) => child.on('close', (code) => done({ code, ...got }))) };
}
const homeWith = (p: ReturnType<typeof project>) => {
  const home = tmp('home');
  saveConfig(home, { ...defaultConfig(), default_profile: 'claude2', drivers: { claude: p.driver, claude2: { ...p.driver, config_dir: join(p.fake, 'two') } } });
  return home;
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test('preview-setup asks the usual account and prints the form', async () => {
  const p = project([GOOD]);
  const file = join(p.fake, 'tried.json');
  writeFileSync(file, JSON.stringify({ command: 'npm start', address: null, happened: 'It ended.', output: '', last: false }));
  const res = await run(homeWith(p), ['preview-setup', 'my-shop', p.folder, '--tried', file]).ended;
  assert.equal(res.code, 0, res.err);
  assert.equal(JSON.parse(res.out.trim().split('\n').at(-1)!).command, 'npm run dev');
  assert.equal(p.asked()[0].configDir, join(p.fake, 'two'));
  assert.match(p.asked()[0].prompt, /npm start/);
  for (const wrong of [[], ['my-shop'], ['my-shop', p.folder, 'x'], ['my-shop', p.folder, '--tried']]) assert.match((await run(homeWith(p), ['preview-setup', ...wrong]).ended).err, /^Usage/);
  assert.match((await run(homeWith(p), ['preview-setup', 'my-shop', join(p.folder, 'not-there')]).ended).err, /is not there/);
});

test('it is refused to an agent, and Claude ends when it is stopped', async () => {
  const p = project([{ wait: true }]);
  const refused = await run(homeWith(p), ['preview-setup', 'my-shop', p.folder], { PLANDESK_HOOKS: '/x' }).ended;
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Only you can do this/);
  assert.equal(p.asked().length, 0);

  const { child, ended } = run(homeWith(p), ['preview-setup', 'my-shop', p.folder]);
  await until(() => p.asked().length === 1, 'Claude to be asked');
  child.kill('SIGTERM');
  assert.equal((await ended).code, 1);
  await until(() => !alive(p.asked()[0].pid), 'Claude to end');
});
