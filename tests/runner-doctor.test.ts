// `doctor`: what on this Mac would keep the runner from doing its work. The CLIs are stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, type RunnerConfig } from '../runner/config.ts';
import { checkDriver, doctor } from '../runner/doctor.ts';
import { fakeGh } from './support/fake-gh.ts';
import { isolateGit, makeRepo, makeRepoWithRemote, sh, tmp } from './support/git.ts';
import { fakeAgyCommand, fakeClaudeCommand } from './support/runner.ts';

isolateGit();

/** A config whose two profiles are the stand-in CLI and whose one repository is real. */
function config(more: Partial<RunnerConfig> = {}): RunnerConfig {
  const c = defaultConfig();
  const command = fakeClaudeCommand(tmp('bin'));
  for (const name of Object.keys(c.drivers)) c.drivers[name] = { ...c.drivers[name], command };
  c.repos = { alpha: { path: makeRepo() } };
  return { ...c, ...more };
}

test('a driver whose command is missing is not ok, with the reason', async () => {
  const c = config();
  const missing = join(tmp('none'), 'claude');
  assert.deepEqual(await checkDriver('claude', { ...c.drivers.claude, command: missing }), {
    name: 'claude',
    ok: false,
    detail: `${missing} is not installed or not on the PATH.`,
  });
  const there = await checkDriver('claude2', c.drivers.claude2);
  assert.deepEqual([there.name, there.ok], ['claude2', true]);
  assert.match(there.detail, /^\d+\.\d+\.\d+/, 'its version');

  c.drivers.claude.command = missing;
  const report = await doctor(c);
  assert.equal(report.ok, false);
  assert.ok(report.lines.includes(`no  Profile claude: ${missing} is not installed or not on the PATH.`), report.lines.join('\n'));
  assert.ok(report.lines.some((l) => /^ok  Profile claude2: \d/.test(l)), report.lines.join('\n'));
});

test('two profiles with different MCP server names fail the check', async () => {
  const c = config();
  const good = await doctor(c);
  assert.equal(good.ok, true, good.lines.join('\n'));
  assert.ok(good.lines.every((l) => l.startsWith('ok  ')), good.lines.join('\n'));

  c.drivers.claude2.mcp_server = 'plandesk';
  const report = await doctor(c);
  assert.equal(report.ok, false);
  const line = report.lines.find((l) => l.startsWith('no  ') && /mcp_server/.test(l));
  assert.ok(line, report.lines.join('\n'));
  assert.match(line, /claude: "pm", claude2: "plandesk"/);
  assert.match(line, /handed .* to the other/);
});

test('Antigravity is looked at only where it is on: there, and signed in', async () => {
  const dir = tmp('agy');
  const command = fakeAgyCommand(dir);
  const env = { FAKE_AGY: join(dir, 'spec.json') };
  writeFileSync(env.FAKE_AGY, '{}');
  const line = async (on: boolean) => (await doctor(config({ antigravity: { on, command } }), { env })).lines.filter((l) => /Antigravity/.test(l));
  assert.deepEqual(await line(false), []);
  assert.deepEqual(await line(true), ['ok  Antigravity: 9.9.9, signed in']);
  writeFileSync(env.FAKE_AGY, '{"out":true}');
  const [out, ...more] = await line(true);
  assert.match(out, /^no  Antigravity is signed out/);
  assert.deepEqual(more, []);
});

test('repositories: one that is not there fails; none at all fails; pull requests need gh signed in', async () => {
  const gone = join(tmp('gone'), 'repo');
  const a = await doctor(config({ repos: { alpha: { path: gone } } }));
  assert.equal(a.ok, false);
  assert.ok(a.lines.some((l) => l.startsWith(`no  Project alpha: ${gone} is not a git repository`)), a.lines.join('\n'));

  const b = await doctor(config({ repos: {} }));
  assert.equal(b.ok, false);
  assert.ok(b.lines.some((l) => /^no  No repository is added/.test(l)), b.lines.join('\n'));

  // A repository on GitHub hands its work in as pull requests: the runner asks gh about them.
  const { repo } = makeRepoWithRemote();
  sh(repo, 'remote', 'set-url', 'origin', 'https://github.com/someone/alpha.git');
  const onGitHub = config({ repos: { alpha: { path: repo } } });
  const gh = fakeGh(tmp('gh'));
  const c = await doctor(onGitHub, { gh: gh.command });
  assert.equal(c.ok, true, c.lines.join('\n'));
  assert.ok(c.lines.some((l) => /^ok  Project alpha: .* \(handed in as pull requests\)$/.test(l)), c.lines.join('\n'));
  assert.ok(c.lines.some((l) => /^ok  gh: /.test(l)), c.lines.join('\n'));
  assert.deepEqual(gh.calls(), [['--version'], ['auth', 'status']]);

  const d = await doctor(onGitHub, { gh: join(tmp('none'), 'gh') });
  assert.equal(d.ok, false);
  assert.ok(d.lines.some((l) => /^no  gh: .* is not installed or not on the PATH/.test(l)), d.lines.join('\n'));

  gh.signOut();
  const e = await doctor(onGitHub, { gh: gh.command });
  assert.equal(e.ok, false);
  assert.ok(e.lines.some((l) => /^no  gh: not signed in to GitHub \(gh auth login\)/.test(l)), e.lines.join('\n'));
  // A repository whose work stays on a branch needs no gh.
  const f = await doctor(config(), { gh: join(tmp('none'), 'gh') });
  assert.equal(f.ok, true, f.lines.join('\n'));
});
