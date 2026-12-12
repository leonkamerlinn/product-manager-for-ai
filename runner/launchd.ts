// The LaunchAgent that keeps the runner up: started when the user logs in, started again when it
// ends. launchd starts it with no shell, so nothing here may lean on one: every path is absolute,
// and the PATH the agents' CLIs, git and gh are found through is written into the file.
//
// A LaunchAgent runs only while its user is logged in. That is wanted: the CLIs' sign-ins are in
// the login keychain.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { plandeskHome } from './config.ts';

export const LABEL = 'com.plandesk.runner';

export const plistPath = (userHome = homedir()) => join(userHome, 'Library', 'LaunchAgents', `${LABEL}.plist`);

export interface PlistOptions {
  /** The node binary. */
  node: string;
  /** `runner/index.ts`. */
  script: string;
  /** The runner's folder (PLANDESK_HOME). */
  home: string;
  /** The PATH the runner and its agents get. */
  path: string;
  logDir: string;
  /** The locale for what the agents run (LANG). launchd gives none, and some tools then read text as ASCII. */
  lang?: string;
}

const text = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const str = (s: string) => `<string>${text(s)}</string>`;

/** The LaunchAgent's file. Throws on a path that is not absolute: launchd would not find it, and would not say so. */
export function plist(o: PlistOptions): string {
  for (const key of ['node', 'script', 'home', 'logDir'] as const) {
    if (!isAbsolute(o[key])) throw new Error(`${key} ("${o[key]}") must be an absolute path.`);
  }
  const folders = o.path.split(delimiter).filter(Boolean);
  if (!folders.length || !folders.every((f) => isAbsolute(f))) throw new Error(`The PATH ("${o.path}") must be a list of absolute folders.`);
  const log = join(o.logDir, 'runner.log');
  const env: Record<string, string> = { PATH: o.path, PLANDESK_HOME: o.home, ...(o.lang ? { LANG: o.lang } : {}) };
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>${str(LABEL)}`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...[o.node, '--disable-warning=ExperimentalWarning', o.script, 'run'].map((a) => `    ${str(a)}`),
    '  </array>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    // The agents build and test: not a job to hold back as background work.
    `  <key>ProcessType</key>${str('Interactive')}`,
    `  <key>WorkingDirectory</key>${str(dirname(dirname(o.script)))}`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...Object.entries(env).map(([k, v]) => `    <key>${text(k)}</key>${str(v)}`),
    '  </dict>',
    `  <key>StandardOutPath</key>${str(log)}`,
    `  <key>StandardErrorPath</key>${str(log)}`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function launchctl(...args: string[]): Promise<{ ok: boolean; said: string }> {
  return new Promise((done) => {
    execFile('/bin/launchctl', args, { timeout: 30_000 }, (error, stdout, stderr) => done({ ok: !error, said: (stderr || stdout || error?.message || '').trim() }));
  });
}

const domain = () => `gui/${userInfo().uid}`;

function macOnly(): void {
  if (process.platform !== 'darwin') throw new Error('launchd is part of macOS: on this system, keep "npm run runner -- run" up some other way.');
}

/** The PATH for the agent: what finds the CLIs in the shell that installs it, and the system's own folders. */
function agentPath(node: string): string {
  const folders = [dirname(node), ...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(folders.filter((f) => f && isAbsolute(f)))].join(delimiter);
}

/** Writes the LaunchAgent and loads it: the runner starts now and at every login. Gives what to tell the user. */
export async function install(): Promise<string[]> {
  macOnly();
  const home = resolve(plandeskHome());
  const logDir = join(home, 'logs');
  const node = process.execPath;
  const file = plistPath();
  const xml = plist({ node, script: join(import.meta.dirname, 'index.ts'), home, path: agentPath(node), logDir, lang: process.env.LANG || 'en_US.UTF-8' });
  mkdirSync(logDir, { recursive: true });
  mkdirSync(dirname(file), { recursive: true });
  // One that is loaded is taken out first: launchd reads the file only when it is loaded.
  await launchctl('bootout', `${domain()}/${LABEL}`);
  writeFileSync(file, xml, { mode: 0o644 });
  const loaded = await launchctl('bootstrap', domain(), file);
  if (!loaded.ok) throw new Error(`launchd did not load ${file}: ${loaded.said}`);
  return [
    `Installed ${file}.`,
    'The runner runs now, and starts whenever you log in. What it prints goes to:',
    `  ${join(logDir, 'runner.log')}`,
    'To run with nobody at the Mac, turn on automatic login (System Settings > Users & Groups): the runner starts only once you are logged in.',
  ];
}

/** Stops the runner that launchd keeps up and removes the LaunchAgent. */
export async function uninstall(): Promise<string[]> {
  macOnly();
  const file = plistPath();
  const out = await launchctl('bootout', `${domain()}/${LABEL}`);
  const there = existsSync(file);
  if (there) rmSync(file);
  if (!out.ok && !there) return ['The runner was not installed.'];
  return [`Removed ${file}. The runner no longer starts at login${out.ok ? ', and the one that ran was stopped' : ''}.`];
}
