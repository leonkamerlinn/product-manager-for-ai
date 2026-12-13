// Making a new project on this Mac (`new`) and asking for names for it (`names`): the menu bar
// app's New project… window runs these two commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig, defaultConfig } from '../runner/config.ts';
import { folderNames } from '../runner/projects.ts';
import { isolateGit, sh, tmp } from './support/git.ts';
import { fakeClaudeCommand } from './support/runner.ts';

isolateGit();

const INDEX = join(import.meta.dirname, '..', 'runner', 'index.ts');

function run(home: string, args: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', INDEX, ...args], {
    env: { ...process.env, PLANDESK_HOME: home, PLANDESK_CAFFEINATE: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const got = { out: '', err: '' };
  child.stdout.on('data', (c: Buffer) => (got.out += c));
  child.stderr.on('data', (c: Buffer) => (got.err += c));
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => child.on('close', (code) => resolve({ code, ...got })));
}

const DESCRIPTION = 'A dashboard that explains where the economy stands: rates, inflation and jobs, in plain words.\n';

test('new makes the folder, a git repository with a first commit, README.md and PROMPT.md, and serves it', async () => {
  const home = tmp('home');
  const parent = tmp('projects');
  const brief = join(tmp('brief'), 'description.txt');
  writeFileSync(brief, DESCRIPTION);
  const folder = join(parent, 'macro-compass');
  const res = await run(home, ['new', folder, '--description', brief]);
  assert.equal(res.code, 0, res.err);
  assert.equal(readFileSync(join(folder, 'PROMPT.md'), 'utf8'), DESCRIPTION);
  assert.equal(readFileSync(join(folder, 'README.md'), 'utf8'), `# macro-compass\n\n${DESCRIPTION}`);
  assert.equal(sh(folder, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(folder, 'log', '--format=%s'), 'Start macro-compass');
  assert.equal(sh(folder, 'status', '--porcelain'), '');
  assert.deepEqual(sh(folder, 'ls-files').split('\n'), ['PROMPT.md', 'README.md']);
  assert.equal(loadConfig(home).repos['macro-compass'].path, folder);
  assert.match(res.out, /Created .*macro-compass/);
  assert.match(res.out, /Added "macro-compass"/);
});

test('new without a description writes a README with the name only, and no PROMPT.md', async () => {
  const home = tmp('home');
  const folder = join(tmp('projects'), 'notes');
  const res = await run(home, ['new', folder]);
  assert.equal(res.code, 0, res.err);
  assert.equal(readFileSync(join(folder, 'README.md'), 'utf8'), '# notes\n');
  assert.equal(existsSync(join(folder, 'PROMPT.md')), false);
});

test('new takes an empty folder that is there, and refuses one with files, a bad name, or a name the config has', async () => {
  const home = tmp('home');
  const parent = tmp('projects');
  mkdirSync(join(parent, 'empty'));
  assert.equal((await run(home, ['new', join(parent, 'empty')])).code, 0);

  mkdirSync(join(parent, 'full'));
  writeFileSync(join(parent, 'full', 'a.txt'), 'a');
  const full = await run(home, ['new', join(parent, 'full')]);
  assert.equal(full.code, 1);
  assert.match(full.err, /not empty/);
  assert.equal(existsSync(join(parent, 'full', '.git')), false, 'nothing made');

  for (const bad of ['.hidden', 'has space', 'x'.repeat(101)]) {
    const res = await run(home, ['new', join(parent, bad)]);
    assert.equal(res.code, 1, bad);
    assert.match(res.err, /letters, digits/, bad);
  }

  const config = loadConfig(home);
  config.repos['taken'] = { path: '/somewhere/else/taken' };
  saveConfig(home, config);
  const taken = await run(home, ['new', join(parent, 'taken')]);
  assert.equal(taken.code, 1);
  assert.match(taken.err, /already/);
  assert.equal(existsSync(join(parent, 'taken')), false);

  const noParent = await run(home, ['new', join(parent, 'missing', 'deeper')]);
  assert.equal(noParent.code, 1);
  assert.match(noParent.err, /folder .* is not there/);
});

test('folderNames keeps names that make a folder: lower case, dashes, no repeats, five at most', () => {
  const said = '1. Macro Compass\n- econ-pulse\n**Rate Watch**\n`econ-pulse`\nthe-economy-explained-in-plain-words-for-everyone-today-and-tomorrow-x\n\nInflation/Jobs\nmacro_lens\nnorth.star\nsixth\nseventh';
  assert.deepEqual(folderNames(said), ['macro-compass', 'econ-pulse', 'rate-watch', 'inflation-jobs', 'macro_lens']);
  assert.deepEqual(folderNames(''), []);
});

test('names asks the default account for names and prints them as JSON', async () => {
  const home = tmp('home');
  const bin = tmp('bin');
  const record = join(bin, 'starts.jsonl');
  const config = defaultConfig();
  config.default_profile = 'claude2';
  config.drivers.claude2 = { ...config.drivers.claude2, command: fakeClaudeCommand(bin), config_dir: join(bin, 'profile2') };
  saveConfig(home, config);
  const brief = join(tmp('brief'), 'description.txt');
  writeFileSync(brief, DESCRIPTION);
  const res = await run(home, ['names', '--description', brief], { FAKE_CLAUDE: JSON.stringify({ mode: 'names', record, said: 'Macro Compass\nEcon Pulse\nRate Watch' }) });
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(JSON.parse(res.out), { names: ['macro-compass', 'econ-pulse', 'rate-watch'] });
  const [started] = readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(started.configDir, join(bin, 'profile2'), 'the default account');
  const args: string[] = started.args;
  assert.equal(args[args.indexOf('--model') + 1], 'haiku');
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(args.includes('--strict-mcp-config'), 'no tool servers');
  assert.equal(args[args.indexOf('--tools') + 1], '', 'no tools');
  assert.match(args[args.indexOf('-p') + 1], /plain words/, 'the description is in the prompt');

  const failing = await run(home, ['names', '--description', brief], { FAKE_CLAUDE: JSON.stringify({ mode: 'auth' }) });
  assert.equal(failing.code, 1);
  assert.match(failing.err, /names/i);
});
