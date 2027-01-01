// The runner's settings: ~/.plandesk/config.json. The user (or the menu bar app) edits the file;
// the runner reads it again whenever it changes, and keeps the last good one when it is broken.
import { existsSync, mkdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AGENT_MODELS, EFFORT_LEVELS, type AgentModel, type EffortLevel } from '../server/domain/types.ts';

/** The CLI's own list. `auto` is the default; `bypassPermissions` only ever comes from the file. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export interface DriverConfig {
  /** The CLI to start: a name on the PATH or a whole path. */
  command: string;
  /** The profile's configuration folder. Left out for the CLI's own default folder. */
  config_dir?: string;
  permission_mode: PermissionMode;
  /** The name Plan desk's MCP server has in this profile. */
  mcp_server: string;
  /** Start the CLI with Plan desk's MCP server only. */
  strict_mcp: boolean;
  /** The tool servers a run may load besides Plan desk's own; [] for Plan desk only. Left out: every one the account has. */
  mcp_servers?: string[];
}

export interface RepoConfig {
  path: string;
  /** Run before a build is handed in; the hand-in is refused while it fails. */
  test_command?: string;
  /** `pr`: push and open a pull request. `branch`: nothing is pushed. Left out: by the repository's remote. */
  deliver?: 'pr' | 'branch';
  /** Run once in a chat's new copy of the repository, such as `npm ci`. */
  setup_command?: string;
  /** Starts the project's app, for the desktop editor's preview. */
  dev_command?: string;
  /** The page of that app. Left out: the first address on this Mac that the command prints. */
  dev_address?: string;
  /** Files git ignores (such as `.env`) that a chat's new copy gets too. None unless listed: an agent can read them there. */
  copy_files?: string[];
}

/** Who reviews finished builds, and finishes what was sent back twice. */
export interface OrchestratorConfig {
  /** Left out: the default profile. */
  profile?: string;
  model: AgentModel;
  effort: EffortLevel;
  /** Review what the agents build before the owner sees it. */
  review: boolean;
}

/** Google's agent, which can build what Claude planned. One switch for all projects; a task can say otherwise. */
export interface AntigravityConfig {
  on: boolean;
  /** Its CLI: a name on the PATH or a whole path. */
  command: string;
  /** Left out: the one that is set in Antigravity. */
  model?: string;
}

export interface RunnerConfig {
  server: string;
  max_active_tasks: number;
  default_profile: string;
  paused: boolean;
  run_timeout_minutes: number;
  /** By profile name. */
  drivers: Record<string, DriverConfig>;
  /** By project name. */
  repos: Record<string, RepoConfig>;
  orchestrator: OrchestratorConfig;
  antigravity: AntigravityConfig;
}

const DRIVER_DEFAULTS = { command: 'claude', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false } as const;

const defaultDrivers = (): Record<string, DriverConfig> => ({
  claude: { ...DRIVER_DEFAULTS },
  claude2: { ...DRIVER_DEFAULTS, config_dir: '~/.claude-2' },
});

const text = (message: string) => z.string(message).trim().min(1, message);

const driver = z.looseObject({
  command: text('must be the command that starts the CLI.').default(DRIVER_DEFAULTS.command),
  config_dir: text('must be a folder.').optional(),
  permission_mode: z.enum(PERMISSION_MODES, `must be one of: ${PERMISSION_MODES.join(', ')}.`).default(DRIVER_DEFAULTS.permission_mode),
  mcp_server: z
    .string('must be the name of the MCP server.')
    .regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be the name of the MCP server: letters, digits, - or _.')
    .default(DRIVER_DEFAULTS.mcp_server),
  strict_mcp: z.boolean('must be true or false.').default(DRIVER_DEFAULTS.strict_mcp),
  mcp_servers: z
    .array(text('must be a list of tool server names.').pipe(z.string().max(100, 'must be a list of tool server names of 100 characters at most.')), 'must be a list of tool server names.')
    .max(50, 'must name 50 tool servers at most.')
    .optional(),
});

/** A file of the repository, by its path in it. Never git's own folder: what is in it decides what git runs. */
const inside = (path: string) => {
  const parts = path.split('/');
  return !path.startsWith('/') && !path.startsWith('~') && !path.includes('\\') && !path.includes('\0') && parts.every((p) => p !== '' && p !== '.' && p !== '..') && parts[0].toLowerCase() !== '.git';
};
const FILES = 'must be a list of files, each by its path inside the repository.';

/** The address of a page that this Mac serves itself. */
export function onThisMac(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, username } = new URL(address);
  return /^https?:$/.test(protocol) && !username && /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/.test(hostname);
}
const PAGE = 'must be the address of a page on this Mac, like http://localhost:3000.';

const repo = z.looseObject({
  path: text('must be the folder of a git repository.'),
  test_command: text('must be a command, or left out.').optional(),
  deliver: z.enum(['pr', 'branch'], 'must be pr or branch.').optional(),
  setup_command: text('must be a command, or left out.').optional(),
  dev_command: text('must be a command, or left out.').optional(),
  dev_address: z.string(PAGE).trim().refine(onThisMac, PAGE).optional(),
  copy_files: z.array(z.string(FILES).trim().refine(inside, FILES), FILES).max(50, 'must name 50 files at most.').optional(),
});

const orchestrator = z.looseObject({
  profile: text('must name one of the drivers.').optional(),
  model: z.enum(AGENT_MODELS, `must be one of: ${AGENT_MODELS.join(', ')}.`).default('opus'),
  effort: z.enum(EFFORT_LEVELS, `must be one of: ${EFFORT_LEVELS.join(', ')}.`).default('high'),
  review: z.boolean('must be true or false.').default(true),
});

const MODEL_NAME = "must be one of Antigravity's models, by its short name, or left out.";
const antigravity = z.looseObject({
  on: z.boolean('must be true or false.').default(false),
  command: text('must be the command that starts the CLI.').default('agy'),
  model: z.string(MODEL_NAME).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/, MODEL_NAME).optional(),
});

const MAX = 'must be a whole number from 1 to 64.';
const MINUTES = 'must be a whole number of minutes from 1 to 1440.';

const schema = z.looseObject({
  server: z
    .string('must be the address of Plan desk.')
    .trim()
    .refine((s) => /^https?:\/\/[^\s/]+/.test(s) && URL.canParse(s), 'must be the address of Plan desk, starting with http:// or https://.')
    .transform((s) => s.replace(/\/+$/, ''))
    .default('http://127.0.0.1:4317'),
  max_active_tasks: z.number(MAX).int(MAX).min(1, MAX).max(64, MAX).default(2),
  default_profile: text('must name one of the drivers.').default('claude'),
  paused: z.boolean('must be true or false.').default(false),
  run_timeout_minutes: z.number(MINUTES).int(MINUTES).min(1, MINUTES).max(1440, MINUTES).default(120),
  drivers: z.record(z.string(), driver, 'must be a list of drivers by profile name.').default({}),
  repos: z.record(z.string(), repo, 'must be a list of repositories by project name.').default({}),
  orchestrator: orchestrator.prefault({}),
  antigravity: antigravity.prefault({}),
});

/** Where the runner keeps everything: `PLANDESK_HOME`, or ~/.plandesk. */
export function plandeskHome(): string {
  return process.env.PLANDESK_HOME?.trim() || join(homedir(), '.plandesk');
}

/** `~` and `~/x` are the user's home folder; everything else is left alone. */
export function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

/** An account's CLI as the owner types it. The folder is named either way: their own terminal may have another one set. */
export const inTerminal = (driver?: Pick<DriverConfig, 'command' | 'config_dir'>): string =>
  driver?.config_dir ? `CLAUDE_CONFIG_DIR=${driver.config_dir} ${driver.command}` : `env -u CLAUDE_CONFIG_DIR ${driver?.command ?? 'claude'}`;

export const configPath = (home: string) => join(home, 'config.json');

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The config an object gives, with a default for everything it leaves out. Throws with sentences
 * that name the wrong keys and have no file in front: the object need not come from one.
 */
export function checkConfig(value: unknown): RunnerConfig {
  if (!isObject(value)) throw new Error('The config must be one JSON object.');
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(
      result.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.') || 'the file'} ${i.message}`)
        .join(' '),
    );
  }
  const config = result.data as RunnerConfig;
  // A driver in the file takes the place of the default of that name; the other defaults stay.
  config.drivers = { ...defaultDrivers(), ...config.drivers };
  if ('manual' in config.drivers) throw new Error('drivers.manual cannot be a driver: "manual" means the user runs the task by hand.');
  if ('antigravity' in config.drivers) throw new Error('drivers.antigravity cannot be a driver: Antigravity has settings of its own, under "antigravity".');
  if (!(config.default_profile in config.drivers)) {
    throw new Error(`default_profile must name one of the drivers (${Object.keys(config.drivers).join(', ')}).`);
  }
  const { profile } = config.orchestrator;
  if (profile !== undefined && !(profile in config.drivers)) throw new Error(`orchestrator.profile must name one of the drivers (${Object.keys(config.drivers).join(', ')}).`);
  return config;
}

function parse(raw: string, file: string): RunnerConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  if (!isObject(json)) throw new Error(`${file} must hold one JSON object.`);
  try {
    return checkConfig(json);
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
}

/** What a folder with no config file gives. */
export function defaultConfig(): RunnerConfig {
  return parse('{}', 'config.json');
}

const RUNNER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** This runner's name for Plan desk: made at the first start and kept in the home folder, so a restart is the same runner. */
export function runnerId(home: string): string {
  const file = join(home, 'runner-id');
  try {
    const id = readFileSync(file, 'utf8').trim();
    if (RUNNER_ID.test(id)) return id;
  } catch {
    // no file yet
  }
  const id = `runner-${randomBytes(6).toString('hex')}`;
  mkdirSync(home, { recursive: true });
  writeFileSync(file, `${id}\n`);
  return id;
}

/** The config in the file, with a default for everything it leaves out. Throws with a sentence that names the wrong field. */
export function loadConfig(home: string): RunnerConfig {
  const file = configPath(home);
  if (!existsSync(file)) return parse('{}', file);
  return parse(readFileSync(file, 'utf8'), file);
}

/** Writes the whole config. The file is written beside the old one and renamed over it, so a reader never sees half of it. */
export function saveConfig(home: string, config: RunnerConfig): void {
  mkdirSync(home, { recursive: true });
  const file = configPath(home);
  const tmp = join(home, `.config.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n');
  renameSync(tmp, file);
}

/**
 * Tells `onGood` each time the file changes to a config that loads, and `onBad` (with what is
 * wrong) each time it changes to one that does not. The caller keeps using the last good one.
 * `loaded` is the config the caller has: a file that says something else by now is a change too.
 * Returns what stops the watching.
 */
export function watchConfig(home: string, onGood: (config: RunnerConfig) => void, onBad: (message: string) => void, loaded?: RunnerConfig): () => void {
  mkdirSync(home, { recursive: true });
  const file = configPath(home);
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  // With no `loaded`, what the file says now is what the caller has.
  let last: string | null = loaded ? null : read();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const check = () => {
    let now: string;
    try {
      now = read();
    } catch {
      return; // replaced under our hands: the next event reads it
    }
    if (now === last) return;
    const first = last === null;
    last = now;
    let config: RunnerConfig;
    try {
      config = parse(now === '' ? '{}' : now, file);
    } catch (e) {
      onBad((e as Error).message);
      return;
    }
    if (first && isDeepStrictEqual(config, loaded)) return; // the file still says what the caller loaded
    try {
      onGood(config);
    } catch (e) {
      onBad((e as Error).message);
    }
  };
  // A save is a rename over the file, so the folder is watched, not the file.
  const watcher = watch(home, (_event, name) => {
    if (name && name !== 'config.json') return;
    clearTimeout(timer);
    timer = setTimeout(check, 30);
  });
  watcher.on('error', () => {});
  // The system starts reporting a moment after the watch is asked for, and a change made in that
  // moment is never reported: look a few times at the start, then now and then in case an event is missed.
  const early = [0, 150, 600, 2000].map((ms) => setTimeout(check, ms));
  const poll = setInterval(check, 5000);
  poll.unref();
  return () => {
    watcher.close();
    clearTimeout(timer);
    for (const t of early) clearTimeout(t);
    clearInterval(poll);
  };
}
