// How the runner starts an agent CLI and what it reads from it. From the CLI the runner reads
// process health only: did the session start, is Plan desk's MCP server connected, was a usage
// limit hit, did the run end in an error. Whether the step got done is Plan desk's to say.
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { expandHome, type DriverConfig } from './config.ts';

export interface RunSpec {
  /** The whole prompt, as Plan desk wrote it. */
  prompt: string;
  sessionId: string;
  /** Continue that session instead of starting it. */
  resume: boolean;
  model: string | null;
  effort: string | null;
  /** The task's worktree. */
  cwd: string;
  /** A settings file for this run (the hand-in gate), if any. */
  settings: string | null;
  /** The CLI's output goes here, untouched. */
  logPath: string;
  /** A review: it reads and runs, and answers with the fixed fields of this JSON schema. No tool to edit with, and no tool server. */
  review?: { schema: string };
  /** Antigravity: folders outside of `cwd` that it may read without asking. */
  readable?: string[];
  /** Added to the CLI's environment, after everything else (the guard's git settings). */
  env?: Record<string, string>;
  /** Each event of the CLI's stream, as it comes (the Agents window's feed). Its errors never reach the run. */
  onEvent?: (event: Record<string, unknown>) => void;
}

export interface StreamFacts {
  /** The session started (a `system/init` event came). */
  init: boolean;
  /** Plan desk's MCP server is connected; null when the session never started, or the server was still connecting then. */
  mcpConnected: boolean | null;
  /** The CLI could not sign in to Claude: the profile's login ran out. */
  signedOut: boolean;
  /** A usage limit refused the run: the time (ms) it is over. */
  limitedUntil: number | null;
  /** In words, why the run failed; null when it did not. */
  error: string | null;
  /** The tool servers the session loaded, by name (from `system/init`); [] when it never started. */
  servers: string[];
  /** The answer in the fixed fields that were asked for. */
  structured?: unknown;
  /** The session's id, where the CLI chooses it itself (Antigravity). */
  session?: string;
}

export interface RunEnd {
  /** null when the process was stopped by a signal or never started. */
  exitCode: number | null;
  signal: string | null;
  facts: StreamFacts;
  /** The last line the CLI wrote to its error output; '' when it wrote none. */
  lastError: string;
}

export interface RunningAgent {
  pid: number;
  done: Promise<RunEnd>;
  /** Ends the run: the CLI and whatever it started. */
  stop(): void;
}

export interface AgentDriver {
  name: string;
  /** Is the CLI there and usable? `detail` is its version, or what is wrong. */
  check(): Promise<{ ok: boolean; detail: string }>;
  start(run: RunSpec): RunningAgent;
}

/** The CLI's arguments for one run. `serverUrl`: Plan desk's address, for `strict_mcp`. */
export function claudeArgs(driver: DriverConfig, run: RunSpec, serverUrl: string): string[] {
  const args = ['-p', run.prompt, run.resume ? '--resume' : '--session-id', run.sessionId];
  if (run.model) args.push('--model', run.model);
  if (run.effort) args.push('--effort', run.effort);
  // Nobody is there to answer a prompt: whatever would ask is refused, and the mode decides the rest.
  args.push('--permission-mode', driver.permission_mode, '--permission-prompts', 'none');
  if (run.review) args.push('--disallowedTools', 'Edit,Write,NotebookEdit', '--json-schema', run.review.schema);
  else args.push('--allowedTools', `mcp__${driver.mcp_server}`);
  if (run.settings) args.push('--settings', run.settings);
  if (run.review) args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: {} }));
  else if (driver.strict_mcp) {
    const url = `${serverUrl.replace(/\/+$/, '')}/mcp`;
    args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { [driver.mcp_server]: { type: 'http', url } } }));
  }
  args.push('--output-format', 'stream-json', '--verbose');
  return args;
}

const ERROR_MAX = 600;

/**
 * Takes the CLI's output a line at a time and keeps the few facts the runner needs.
 * `mcpServer`: the profile's name for Plan desk's server; null when the run is started without it.
 */
export function streamReader(mcpServer: string | null = 'pm', onEvent?: (event: Record<string, unknown>) => void): { line(raw: string): void; facts(): StreamFacts } {
  let init = false;
  let mcpConnected: boolean | null = null;
  let signedOut = false;
  let limitedUntil: number | null = null;
  let assistantError: string | null = null;
  let result: { failed: boolean; said: string } | null = null;
  let structured: unknown;
  let servers: string[] = [];

  return {
    line(raw) {
      const trimmed = raw.trim();
      if (!trimmed.startsWith('{')) return;
      let e: Record<string, any>;
      try {
        e = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (onEvent) {
        try {
          onEvent(e);
        } catch {
          // the feed is a convenience: the run goes on
        }
      }
      // Found by its type: hook events come before it.
      if (e.type === 'system' && e.subtype === 'init') {
        init = true;
        const listed: { name?: string; status?: string }[] = Array.isArray(e.mcp_servers) ? e.mcp_servers : [];
        // Still connecting is not known yet. A server that is not listed, or that failed, is not connected.
        const mine = listed.find((s) => s.name === mcpServer)?.status;
        servers = listed.map((s) => s.name).filter((n): n is string => typeof n === 'string' && n !== '');
        if (mcpServer !== null) mcpConnected = mine === 'connected' ? true : mine === 'pending' ? null : false;
      } else if (e.type === 'rate_limit_event') {
        // `allowed` with only the paid overage refused is not a limit.
        if (e.rate_limit_info?.status === 'rejected') {
          const resets = Number(e.rate_limit_info.resetsAt);
          limitedUntil = Number.isFinite(resets) && resets > 0 ? resets * 1000 : Date.now() + 3_600_000;
        }
      } else if (e.type === 'assistant' && typeof e.error === 'string' && e.error) {
        assistantError = e.error;
        if (e.error === 'authentication_failed') signedOut = true;
      } else if (e.type === 'result') {
        // `subtype` says success even for a failed sign-in, and a refused tool call is not a failed run.
        const text = typeof e.result === 'string' ? e.result.trim() : '';
        structured = e.structured_output;
        result = { failed: e.is_error === true, said: text || String(e.terminal_reason ?? 'error') };
      }
    },
    facts() {
      let error: string | null = null;
      if (result) error = result.failed ? [assistantError, result.said].filter(Boolean).join(': ') : null;
      else error = assistantError;
      return { init, mcpConnected, signedOut, limitedUntil, error: error === null ? null : error.slice(0, ERROR_MAX), servers, ...(structured !== undefined && { structured }) };
    },
  };
}

/** The facts of a whole run, from its output lines. `mcpServer`: the profile's name for Plan desk's server. */
export async function readStream(lines: AsyncIterable<string>, mcpServer = 'pm'): Promise<StreamFacts> {
  const reader = streamReader(mcpServer);
  for await (const line of lines) reader.line(line);
  return reader.facts();
}

/** A resumed run that never started its session: the session is gone, and the next attempt starts a new one. */
export function sessionGone(facts: StreamFacts, resumed: boolean): boolean {
  return resumed && !facts.init;
}

const notThere = (command: string) => `${command} is not installed or not on the PATH.`;

/** After the CLI ends, whatever still holds its output open gets this long. */
const OUTPUT_GRACE_MS = 2000;
/** After a polite stop, this long until it is killed. */
const KILL_AFTER_MS = 10_000;

/**
 * Starts a CLI and reads its output a line at a time. Its standard input is closed: it would wait for
 * one. It has a process group of its own, so a stop reaches the tools it started too.
 */
export function launch(command: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv; logPath: string }, reader: { line(raw: string): void; facts(): StreamFacts }): RunningAgent {
  mkdirSync(dirname(o.logPath), { recursive: true });
  const log = openSync(o.logPath, 'a');
  const child = spawn(command, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let ended = false;
  let startError: string | null = null;
  let kill: ReturnType<typeof setTimeout> | undefined;
  const decoder = new StringDecoder('utf8');
  let rest = '';

  child.stdout!.on('data', (chunk: Buffer) => {
    if (ended) return;
    writeSync(log, chunk);
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) reader.line(line);
  });
  let errTail = '';
  child.stderr!.on('data', (chunk: Buffer) => {
    errTail = (errTail + chunk.toString('utf8')).slice(-2000);
    try {
      appendFileSync(`${o.logPath}.err`, chunk);
    } catch {
      // the log is a convenience: a full disk must not end the run
    }
  });

  const done = new Promise<RunEnd>((resolve) => {
    const finish = (exitCode: number | null, signal: string | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(kill);
      if (rest) reader.line(rest);
      closeSync(log);
      const facts = reader.facts();
      if (startError && !facts.error) facts.error = startError;
      const lastError = errTail.trim().split('\n').pop()?.trim().slice(0, 300) ?? '';
      resolve({ exitCode, signal, facts, lastError });
    };
    child.on('error', (e: NodeJS.ErrnoException) => {
      startError = e.code === 'ENOENT' ? notThere(command) : `Could not start ${command}: ${e.message}`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
    // `close` waits for the output to end, and something the CLI started may hold it open.
    child.on('exit', (code, signal) => setTimeout(() => finish(code, signal), OUTPUT_GRACE_MS).unref());
  });

  const signalGroup = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };

  return {
    pid: child.pid ?? 0,
    done,
    stop() {
      if (ended || !child.pid) return;
      signalGroup('SIGTERM');
      clearTimeout(kill);
      kill = setTimeout(() => signalGroup('SIGKILL'), KILL_AFTER_MS);
      kill.unref();
    },
  };
}

/** Is the CLI there? Its version, or what is wrong. */
export function versionOf(command: string, env: NodeJS.ProcessEnv): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    execFile(command, ['--version'], { timeout: 15_000, env }, (error, stdout, stderr) => {
      if (!error) return resolve({ ok: true, detail: stdout.trim().split('\n')[0] ?? '' });
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return resolve({ ok: false, detail: notThere(command) });
      resolve({ ok: false, detail: `${command} --version failed: ${(stderr || error.message).trim().split('\n')[0]}` });
    });
  });
}

export class ClaudeDriver implements AgentDriver {
  name: string;
  config: DriverConfig;
  serverUrl: string;
  extraEnv: Record<string, string>;

  /** `env`: added to the CLI's environment (the tests' fake CLI is told what to do this way). */
  constructor(name: string, config: DriverConfig, opts: { serverUrl: string; env?: Record<string, string> }) {
    this.name = name;
    this.config = config;
    this.serverUrl = opts.serverUrl;
    this.extraEnv = opts.env ?? {};
  }

  /**
   * The profile's folder is set only when the driver names one. For the CLI's own default folder
   * the variable must be absent: set to that folder, the CLI looks for another configuration file.
   */
  env(run?: Pick<RunSpec, 'env'>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.extraEnv, ...run?.env };
    delete env.CLAUDE_CONFIG_DIR;
    if (this.config.config_dir) env.CLAUDE_CONFIG_DIR = expandHome(this.config.config_dir);
    return env;
  }

  check(): Promise<{ ok: boolean; detail: string }> {
    return versionOf(this.config.command, this.env());
  }

  start(run: RunSpec): RunningAgent {
    return launch(this.config.command, claudeArgs(this.config, run, this.serverUrl), { cwd: run.cwd, env: this.env(run), logPath: run.logPath }, streamReader(run.review ? null : this.config.mcp_server, run.onEvent));
  }
}
