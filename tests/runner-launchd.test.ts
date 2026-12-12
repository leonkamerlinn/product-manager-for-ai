// The LaunchAgent that keeps the runner up. Only the file's text is made here: loading it into
// launchd changes the Mac, and is the owner's check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { LABEL, plist, plistPath } from '../runner/launchd.ts';

const OPTS = {
  node: '/opt/homebrew/bin/node',
  script: '/Users/someone/plan desk/runner/index.ts',
  home: '/Users/someone/.plandesk',
  path: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
  logDir: '/Users/someone/.plandesk/logs',
};

/** The plist as launchd reads it (macOS's own reader). */
function read(xml: string): Record<string, any> {
  const file = join(mkdtempSync(join(tmpdir(), 'plandesk-plist-')), 'agent.plist');
  writeFileSync(file, xml);
  execFileSync('plutil', ['-lint', file]);
  return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
}

test('the plist has KeepAlive, RunAtLoad, absolute paths and a PATH', { skip: process.platform !== 'darwin' && 'plutil is part of macOS' }, () => {
  const p = read(plist(OPTS));
  assert.equal(p.Label, 'com.plandesk.runner');
  assert.equal(LABEL, 'com.plandesk.runner');
  assert.equal(p.KeepAlive, true);
  assert.equal(p.RunAtLoad, true);
  // launchd starts it with no shell: no PATH lookup, no "~", no folder to be relative to.
  assert.deepEqual(p.ProgramArguments, ['/opt/homebrew/bin/node', '--disable-warning=ExperimentalWarning', '/Users/someone/plan desk/runner/index.ts', 'run']);
  for (const path of [p.ProgramArguments[0], p.ProgramArguments[2], p.StandardOutPath, p.StandardErrorPath, p.WorkingDirectory]) assert.ok(isAbsolute(path), path);
  // The agents' CLIs, git and gh are found through this: launchd's own PATH has none of Homebrew's folders.
  assert.deepEqual(p.EnvironmentVariables, { PATH: OPTS.path, PLANDESK_HOME: OPTS.home });
  assert.equal(p.StandardOutPath, '/Users/someone/.plandesk/logs/runner.log');
  assert.equal(p.StandardErrorPath, '/Users/someone/.plandesk/logs/runner.log');
  assert.equal(p.WorkingDirectory, '/Users/someone/plan desk');
  // Not a background job: launchd would hold such a job's children, the agents, back too.
  assert.equal(p.ProcessType, 'Interactive');
  // launchd gives a job no locale: the one of the shell that installed it is passed on.
  assert.equal(read(plist({ ...OPTS, lang: 'en_US.UTF-8' })).EnvironmentVariables.LANG, 'en_US.UTF-8');
});

test('names that XML would read as markup are written as text', { skip: process.platform !== 'darwin' && 'plutil is part of macOS' }, () => {
  const odd = '/Users/someone/R&D <new> "x"/runner/index.ts';
  const p = read(plist({ ...OPTS, script: odd }));
  assert.equal(p.ProgramArguments[2], odd);
});

test('a path that is not absolute is refused', () => {
  assert.throws(() => plist({ ...OPTS, node: 'node' }), /node.*must be an absolute path/);
  assert.throws(() => plist({ ...OPTS, home: '~/.plandesk' }), /home.*must be an absolute path/);
  assert.throws(() => plist({ ...OPTS, path: '' }), /PATH/);
});

test("the file goes to the user's LaunchAgents folder", () => {
  assert.equal(plistPath('/Users/someone'), '/Users/someone/Library/LaunchAgents/com.plandesk.runner.plist');
});
