// `doctor`: what on this Mac would keep the runner from doing its work. It reads and asks, and
// changes nothing. A driver's check is the same one the runner reports in its hello.
import { execFile } from 'node:child_process';
import { expandHome, type DriverConfig, type RunnerConfig } from './config.ts';
import { AntigravityDriver } from './antigravity.ts';
import { ClaudeDriver } from './drivers.ts';
import { deliveryOf } from './worktree.ts';

export interface DriverCheck {
  name: string;
  ok: boolean;
  /** The CLI's version, or what is wrong. */
  detail: string;
}

export interface DoctorOptions {
  /** GitHub's CLI. Default: `gh` on the PATH. */
  gh?: string;
  /** Added to the CLIs' environment. */
  env?: Record<string, string>;
}

/** Is the profile's CLI there and does it start? Asked with the profile's own folder, as a run is. */
export async function checkDriver(name: string, driver: DriverConfig, env?: Record<string, string>): Promise<DriverCheck> {
  const { ok, detail } = await new ClaudeDriver(name, driver, { serverUrl: '', env })
    .check()
    .catch((e: Error) => ({ ok: false, detail: e.message }));
  return { name, ok, detail };
}

/** A command's first line of output; `missing` when there is no such command. */
function ask(command: string, args: string[], cwd?: string): Promise<{ ok: boolean; missing: boolean; said: string }> {
  return new Promise((done) => {
    execFile(command, args, { cwd, timeout: 20_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (error, stdout, stderr) => {
      const said = (error ? stderr || stdout || error.message : stdout).trim().split('\n')[0] ?? '';
      done({ ok: !error, missing: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT', said });
    });
  });
}

/** The lines of the report (each starts with `ok  ` or `no  `), and whether all of them are ok. */
export async function doctor(config: RunnerConfig, opts: DoctorOptions = {}): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  const good = (line: string) => lines.push(`ok  ${line}`);
  const bad = (line: string) => {
    ok = false;
    lines.push(`no  ${line}`);
  };

  // The profiles' CLIs.
  const names = Object.keys(config.drivers);
  for (const check of await Promise.all(names.map((name) => checkDriver(name, config.drivers[name], opts.env)))) {
    (check.ok ? good : bad)(`Profile ${check.name}: ${check.detail}`);
  }
  if (!config.drivers[config.default_profile]) bad(`default_profile is "${config.default_profile}", which is not one of the profiles (${names.join(', ')}).`);
  // A session's history names Plan desk's tools by the server's name: under another name the
  // profile that takes a session over would not have the tools the session has been calling.
  const servers = new Set(names.map((name) => config.drivers[name].mcp_server));
  if (servers.size > 1) {
    bad(
      `The profiles name Plan desk's MCP server differently (${names.map((n) => `${n}: "${config.drivers[n].mcp_server}"`).join(', ')}). ` +
        'A session handed from one profile to the other would not find its tools: give them the same mcp_server.',
    );
  } else if (names.length > 1) {
    good(`Every profile calls Plan desk's MCP server "${[...servers][0]}".`);
  }

  if (config.antigravity.on) {
    const { ok: there, detail } = await new AntigravityDriver(config.antigravity, { env: opts.env }).check();
    if (there) good(`Antigravity: ${detail}, signed in`);
    else bad(/^Antigravity/.test(detail) ? detail : `Antigravity: ${detail}`);
  }

  // git, and the repositories.
  const git = await ask('git', ['--version']);
  (git.ok ? good : bad)(git.missing ? 'git: git is not installed or not on the PATH.' : `git: ${git.said}`);
  const projects = Object.entries(config.repos);
  if (!projects.length) bad('No repository is added, so there is nothing to run. Add one: npm run runner -- add <path>');
  let pullRequests = false;
  for (const [project, repo] of projects) {
    const path = expandHome(repo.path);
    const inside = git.ok ? await ask('git', ['rev-parse', '--show-toplevel'], path) : { ok: false };
    if (!inside.ok) {
      bad(`Project ${project}: ${path} is not a git repository (or is not there).`);
      continue;
    }
    const deliver = repo.deliver ?? (await deliveryOf(path).catch(() => 'branch' as const));
    pullRequests ||= deliver === 'pr';
    good(`Project ${project}: ${path} (${deliver === 'pr' ? 'handed in as pull requests' : 'its work stays on a branch here'})`);
  }

  // GitHub's CLI: the agents open pull requests with it, and the runner asks it whether one is merged.
  if (pullRequests) {
    const gh = opts.gh ?? 'gh';
    const version = await ask(gh, ['--version']);
    if (version.missing) bad(`gh: ${gh} is not installed or not on the PATH. A project that hands its work in as pull requests needs it (brew install gh).`);
    else if (!version.ok) bad(`gh: ${version.said}`);
    else if (!(await ask(gh, ['auth', 'status'])).ok) bad('gh: not signed in to GitHub (gh auth login).');
    else good(`gh: ${version.said}, signed in`);
  }
  return { ok, lines };
}
