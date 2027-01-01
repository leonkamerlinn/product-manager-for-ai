// Whether each account's agents reach the owner's tasks. Every Claude account signs in to Plan desk
// by itself, and `--version` says nothing of that, so the CLI is asked how its tool servers are
// (`mcp_status`). No message goes out, so it costs nothing at Claude.
import { randomUUID } from 'node:crypto';
import { startCli } from './chat/cli.ts';
import { readLine, serversLine, type Servers } from './chat/protocol.ts';
import type { DriverConfig, RunnerConfig } from './config.ts';
import { ClaudeDriver } from './drivers.ts';

/** Whether an account's agents have Plan desk's tools. `signed-out`: the account is not signed in there. `missing`: the account does not know the server. `failed`: it did not answer. */
export type DeskState = 'connected' | 'signed-out' | 'missing' | 'failed';

/** What the CLI said of its tool servers means this for Plan desk's; null while it is not known yet. */
export function deskStateOf(servers: Servers, name: string): DeskState | null {
  const status = servers[name];
  if (status === 'connected') return 'connected';
  if (status === 'pending') return null;
  return status === undefined ? 'missing' : status === 'needs-auth' ? 'signed-out' : 'failed';
}

const ASK_MS = 15_000;
const ASK_EVERY_MS = 300;
/** Once its input is closed the CLI ends by itself. */
const END_MS = 10_000;

/** Starts the account's CLI with Plan desk's server alone, asks, and lets it end. null: it cannot say, as an older one or one that is not there. */
export async function askDesk(name: string, driver: DriverConfig, o: { serverUrl: string; cwd: string; env?: Record<string, string>; signal?: AbortSignal; ms?: number; everyMs?: number }): Promise<DeskState | null> {
  // The owner's hooks are for work: this is none, and it happens every few minutes.
  const settings = JSON.stringify({ disableAllHooks: true, allowedMcpServers: [{ serverName: driver.mcp_server }] });
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--settings', settings];
  if (driver.strict_mcp) args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { [driver.mcp_server]: { type: 'http', url: `${o.serverUrl.replace(/\/+$/, '')}/mcp` } } }));
  let answered: (servers: Servers | null) => void = () => {};
  const cli = startCli({
    command: driver.command,
    args,
    cwd: o.cwd,
    env: new ClaudeDriver(name, driver, { serverUrl: o.serverUrl, env: o.env }).env(),
    onLine: (raw) => {
      const line = readLine(raw);
      if (line?.is === 'answered') answered(line.servers ?? null);
    },
  });
  const gone = cli.done.then(() => null);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((r) => (deadline = setTimeout(() => r('late'), o.ms ?? ASK_MS)));
  let connecting = false;
  const finish = () => cli.finish();
  o.signal?.addEventListener('abort', finish, { once: true });
  try {
    for (;;) {
      const answer = new Promise<Servers | null>((r) => (answered = r));
      cli.write(serversLine(randomUUID()));
      const servers = await Promise.race([answer, gone, late]);
      if (!servers || o.signal?.aborted) return null;
      if (servers === 'late') return connecting ? 'failed' : null;
      const state = deskStateOf(servers, driver.mcp_server);
      if (state) return state;
      connecting = true;
      await new Promise((r) => setTimeout(r, o.everyMs ?? ASK_EVERY_MS));
    }
  } finally {
    clearTimeout(deadline);
    o.signal?.removeEventListener('abort', finish);
    finish();
    setTimeout(() => cli.kill(), END_MS).unref();
  }
}

/** What is known of the accounts, which the chats and the app share. */
export interface Desks {
  /** undefined while it is not known. */
  of(account: string): DeskState | undefined;
  /** A chat with that account found it out. */
  told(account: string, state: DeskState): void;
  /** Asks those whose turn it is. */
  look(): Promise<void>;
  start(): void;
  stop(): void;
}

const LOOK_MS = 60_000;
/** One that is connected mostly stays so. One that is not is asked at each look: the owner may just have signed it in. */
const CONNECTED_MS = 5 * 60_000;

export function createDesks(o: {
  /** The runner's folder, where the CLI is asked. */
  home: string;
  config: () => RunnerConfig;
  onChange: () => void;
  /** Default: its CLI (`askDesk`). */
  ask?: (account: string, driver: DriverConfig, signal: AbortSignal) => Promise<DeskState | null>;
  now?: () => number;
  log?: (line: string) => void;
}): Desks {
  const now = o.now ?? Date.now;
  const ask = o.ask ?? ((name, driver, signal) => askDesk(name, driver, { serverUrl: o.config().server, cwd: o.home, signal }));
  /** `of`: the settings it was asked with. */
  const known = new Map<string, { state: DeskState | null; at: number; of: string }>();
  const asking = new Set<string>();
  const ending = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;

  const settingsOf = (name: string): string | null => {
    const { drivers, server } = o.config();
    return drivers[name] ? JSON.stringify([drivers[name], server]) : null;
  };
  const entryOf = (name: string) => {
    const entry = known.get(name);
    return entry && entry.of === settingsOf(name) ? entry : undefined;
  };
  function take(name: string, state: DeskState | null, of: string): void {
    const was = entryOf(name)?.state ?? null;
    known.set(name, { state, at: now(), of });
    if (state !== was) o.onChange();
  }

  async function lookAt(name: string): Promise<void> {
    const of = settingsOf(name);
    const before = entryOf(name);
    if (!of || asking.has(name)) return;
    if (before && (before.state === 'connected' || before.state === null) && now() - before.at < CONNECTED_MS) return;
    asking.add(name);
    try {
      const state = await ask(name, o.config().drivers[name], ending.signal);
      // A chat may have found it out meanwhile, or the settings are others by now.
      if (!ending.signal.aborted && entryOf(name) === before && settingsOf(name) === of) take(name, state, of);
    } catch (e) {
      o.log?.(`Whether the ${name} account reaches Plan desk could not be asked: ${(e as Error).message}`);
    } finally {
      asking.delete(name);
    }
  }
  const look = async () => void (await Promise.all(Object.keys(o.config().drivers).map(lookAt)));

  return {
    of: (name) => entryOf(name)?.state ?? undefined,
    told(name, state) {
      const of = settingsOf(name);
      if (of) take(name, state, of);
    },
    look,
    start() {
      if (timer || ending.signal.aborted) return;
      void look();
      timer = setInterval(() => void look(), LOOK_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      ending.abort();
    },
  };
}
