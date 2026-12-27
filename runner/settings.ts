// What a change to the runner's settings may touch. The `set` and `remove` commands, and through
// them the menu bar app's window, go through here: a change names settings the runner knows, of
// accounts and repositories that are there, and the whole config is checked before it is written.
import { isDeepStrictEqual } from 'node:util';
import { PERMISSION_MODES, checkConfig, configPath, defaultConfig, expandHome, loadConfig, type RepoConfig, type RunnerConfig } from './config.ts';
import { serversSeen } from './servers.ts';
import { isFresh, type RunnerStatus } from './status.ts';
import { deliveryOf } from './worktree.ts';

/** A JSON merge patch (RFC 7386) over the config. `null` puts a setting back to its default. */
export type Patch = Record<string, unknown>;

export interface Change {
  /** As `set` takes it: `server`, `drivers.claude2.permission_mode`, `repos.my.shop.deliver`. */
  key: string;
  /** What the setting is now. `undefined`: it was taken out. */
  value: unknown;
}

const TOP = ['server', 'max_active_tasks', 'default_profile', 'paused', 'run_timeout_minutes'];
/** The settings of one account and of one repository. A repository's `path` is not among them. */
const FIELDS = {
  drivers: ['command', 'config_dir', 'permission_mode', 'mcp_server', 'strict_mcp', 'mcp_servers'],
  repos: ['test_command', 'deliver', 'setup_command', 'dev_command', 'dev_address', 'copy_files'],
};
/** The settings of which there is one: of the Senior Orchestrator, and of Antigravity. */
const SINGLE: Record<string, string[]> = { orchestrator: ['profile', 'model', 'effort', 'review'], antigravity: ['on', 'command', 'model'] };
const isSingle = (key: string) => Object.hasOwn(SINGLE, key);
type Group = keyof typeof FIELDS;
const KIND: Record<Group, string> = { drivers: 'account', repos: 'repository' };
const NUMBERS = ['max_active_tasks', 'run_timeout_minutes'];
const SWITCHES = ['paused', 'strict_mcp', 'review', 'on'];

const NONE_MADE =
  'set takes no account and no repository out, and makes none. A repository comes with "add <path>" and goes with "remove <project>"; an account is written in the config file by hand.';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isGroup = (key: string): key is Group => Object.hasOwn(FIELDS, key);

const notASetting = (key: string) =>
  new Error(
    `${key} is not a setting. The settings are: ${TOP.join(', ')}, drivers.<name>.<field> (${FIELDS.drivers.join(', ')}), repos.<name>.<field> (${FIELDS.repos.join(', ')}), orchestrator.<field> (${SINGLE.orchestrator.join(', ')}) and antigravity.<field> (${SINGLE.antigravity.join(', ')}).`,
  );

function unknownName(group: Group, name: string, config: RunnerConfig): Error {
  const names = Object.keys(config[group]);
  const there = names.length > 0 ? `There are: ${names.join(', ')}.` : `There are none: a repository comes with "add <path>".`;
  return new Error(`No ${KIND[group]} named "${name}" is in the config. ${there}`);
}

/** The value a command line gives, by the kind of the setting. Text that does not fit is passed on, and the schema's sentence answers. */
function read(field: string, value: string | null): unknown {
  if (value === null) return null;
  if (NUMBERS.includes(field) && /^-?\d+$/.test(value)) return Number(value);
  if (SWITCHES.includes(field) && (value === 'true' || value === 'false')) return value === 'true';
  // A list of names, separated by commas; nothing for Plan desk's own server only.
  if (field === 'mcp_servers' || field === 'copy_files') return value.split(',').map((name) => name.trim()).filter(Boolean);
  return value;
}

/** The patch that sets one key as the command line gives it. `value` null: back to the default. */
export function patchFor(key: string, value: string | null): Patch {
  if (!key.includes('.')) return { [key]: read(key, value) };
  const group = key.slice(0, key.indexOf('.'));
  const rest = key.slice(group.length + 1);
  if (isSingle(group) && SINGLE[group].includes(rest)) return { [group]: { [rest]: read(rest, value) } };
  // A name may have dots of its own: the field is what follows the last one.
  const cut = rest.lastIndexOf('.');
  if (!isGroup(group) || cut < 0) throw notASetting(key);
  const field = rest.slice(cut + 1);
  return { [group]: { [rest.slice(0, cut)]: { [field]: read(field, value) } } };
}

interface Leaf {
  path: string[];
  value: unknown;
}

/** Every setting the patch names, in its order. Refuses what is not a setting of an account or a repository that is there. */
function leaves(config: RunnerConfig, patch: Patch): Leaf[] {
  const found: Leaf[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (TOP.includes(key)) {
      found.push({ path: [key], value });
      continue;
    }
    if (isSingle(key) && isObject(value)) {
      for (const [field, to] of Object.entries(value)) {
        if (!SINGLE[key].includes(field)) throw notASetting(`${key}.${field}`);
        found.push({ path: [key, field], value: to });
      }
      continue;
    }
    if (!isGroup(key)) throw notASetting(key);
    if (!isObject(value)) throw new Error(NONE_MADE);
    for (const [name, fields] of Object.entries(value)) {
      if (!Object.hasOwn(config[key], name)) throw unknownName(key, name, config);
      if (!isObject(fields)) throw new Error(NONE_MADE);
      for (const [field, to] of Object.entries(fields)) {
        const path = [key, name, field];
        if (key === 'repos' && field === 'path') throw new Error(`${path.join('.')} is not changed by set: remove the repository and add it again.`);
        if (!FIELDS[key].includes(field)) throw notASetting(path.join('.'));
        found.push({ path, value: to });
      }
    }
  }
  return found;
}

const at = (from: unknown, path: string[]): unknown => path.reduce<unknown>((o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), from);

/**
 * `config` with `patch` laid onto it and checked; `changed` has each setting whose value now
 * differs, in the patch's order. Throws with a sentence for the person. `file` is the config
 * file's path, for the sentences that name it. `config` itself is not changed.
 */
export function change(config: RunnerConfig, patch: unknown, file: string): { config: RunnerConfig; changed: Change[] } {
  if (!isObject(patch)) throw new Error('A change is one JSON object of settings, like {"max_active_tasks": 3}.');
  const named = leaves(config, patch);

  // Onto the config in use, not onto the file: an account the file writes in part is whole here.
  const copy = structuredClone(config);
  const ready = defaultConfig();
  for (const { path, value } of named) {
    const holder = at(copy, path.slice(0, -1)) as Record<string, unknown>;
    const field = path[path.length - 1];
    // Back to the default: the ready account's own value where it has one, else the key goes and the schema fills it.
    const to = value === null ? at(ready, path) : value;
    if (to === undefined) delete holder[field];
    else holder[field] = to;
  }

  for (const [name, driver] of Object.entries(copy.drivers)) {
    if (driver.permission_mode === 'bypassPermissions' && config.drivers[name].permission_mode !== 'bypassPermissions') {
      throw new Error(`bypassPermissions is chosen only by hand: write it as the permission_mode of "${name}" in ${file}. set does not choose it.`);
    }
  }

  const checked = checkConfig(copy);
  const changed: Change[] = [];
  for (const { path } of named) {
    const value = at(checked, path);
    if (!isDeepStrictEqual(value, at(config, path))) changed.push({ key: path.join('.'), value });
  }
  return { config: checked, changed };
}

/**
 * `config` without the repository. Throws for an unknown name, and when `status` is fresh at
 * `now` and lists a running step of that project.
 */
export function withoutRepo(config: RunnerConfig, project: string, status: RunnerStatus | null, now: number): RunnerConfig {
  if (!Object.hasOwn(config.repos, project)) throw unknownName('repos', project, config);
  // A status file nobody writes any more is of a runner that is gone: what it lists does not run.
  const step = status !== null && isFresh(status, now) ? status.running.find((r) => r.project === project) : undefined;
  if (step) {
    throw new Error(
      `Task #${step.task_id} of "${project}" is running a step now. Remove the repository when the step is over; pause the runner first if it should start no other step of it.`,
    );
  }
  const copy = structuredClone(config);
  delete copy.repos[project];
  return copy;
}

/**
 * `config` with the repository. Of a project that is there, the other settings stay, and what `repo`
 * says is new. `at`: its place in the list; left out, where it is, or at the end.
 */
export function withRepo(config: RunnerConfig, project: string, repo: RepoConfig, at?: number): RunnerConfig {
  const copy = structuredClone(config);
  const all = Object.entries(copy.repos);
  const was = all.findIndex(([name]) => name === project);
  const entry: [string, RepoConfig] = [project, { ...(was < 0 ? {} : all[was][1]), ...repo }];
  if (was >= 0) all.splice(was, 1);
  all.splice(at ?? (was < 0 ? all.length : was), 0, entry);
  copy.repos = Object.fromEntries(all);
  return copy;
}

/** The settings in use, as `config` prints them and the desktop app shows them. */
export async function shownSettings(home: string) {
  const config = loadConfig(home);
  // What each repository's remote decides, whatever its `deliver` says: it is what "left out" would give.
  const asked = await Promise.all(
    Object.entries(config.repos).map(async ([name, repo]) => [name, await deliveryOf(expandHome(repo.path)).catch(() => 'branch' as const)] as const),
  );
  return { file: configPath(home), config, remote_delivers: Object.fromEntries(asked), permission_modes: PERMISSION_MODES, servers_seen: serversSeen(home) };
}
