// Antigravity's CLI (`agy`), which builds where the owner has it on. It has no tool of Plan desk: it
// changes files in the task's copy and answers in fixed fields, and the runner does the rest.
//
// It always runs in its own sandbox: no network for its commands, and nothing written outside of the
// copy but in the Mac's folder for temporary files. That holds for the agents it starts, too. Its rules
// are given for one run (`--settings`), so the owner's own settings stay as they are. What the sandbox
// does not hold is closed by rules: the owner's tool servers and pages of the web, which are reached
// outside of it, and the folders from which Antigravity itself starts programs, outside of it too (hooks and
// tool servers in `.agents` and its other names). Its web search has no switch (1.6.4): what it searches
// for goes to Google, as its prompts do.
import { execFile } from 'node:child_process';
import { lstatSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import type { AntigravityConfig } from './config.ts';
import { launch, versionOf, type AgentDriver, type RunningAgent, type RunSpec, type StreamFacts } from './drivers.ts';

export const ANTIGRAVITY = 'antigravity';

/** What it answers with. */
export const BUILD_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['done', 'stuck'] },
    summary: { type: 'string' },
    test_steps: { type: 'array', items: { type: 'object', properties: { action: { type: 'string' }, expected: { type: 'string' } }, required: ['action', 'expected'] } },
    why: { type: 'string' },
  },
  required: ['outcome', 'summary', 'test_steps', 'why'],
});

/** The folders it reads programs to start from. */
export const OF_ANTIGRAVITY = ['.agents', '.agent', '_agents', '_agent', '.gemini'];
/** What a build must not write to: those, the same of Claude's, who comes after it, and git's. */
export const CLOSED = [...OF_ANTIGRAVITY, '.claude', '.mcp.json', '.git'];

/** One rule names one path: these signs mean something else in it. */
const RULE_SIGNS = /[()*?,[\]{}\n\r]/;

/** This copy cannot be built in by Antigravity: Claude does it. In words for the task's page. */
export class NotForAntigravity extends Error {}

const isInside = (folder: string, path: string) => path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
const inOrAt = (folder: string, path: string) => path === folder || isInside(folder, path);

/**
 * Follows a link one step after the other, as the system does, and gives a place on its way that the
 * agent could write to, or where it ends when files of the copy would be found under it: null when
 * there is none. `closed`: the folders of the copy that it cannot write to.
 */
function wayThrough(link: string, copy: string, closed: string[]): string | null {
  let at = dirname(link);
  const todo = [basename(link)];
  for (let links = 0; todo.length; ) {
    const part = todo.shift()!;
    if (part === '' || part === '.') continue;
    if (part === '..') {
      at = dirname(at);
      continue;
    }
    const path = join(at, part);
    if (isInside(copy, path) && !closed.some((c) => inOrAt(c, path))) return path;
    let target: string | null = null;
    try {
      target = readlinkSync(path);
    } catch {
      // no link, or nothing there
    }
    if (target === null) {
      at = path;
      continue;
    }
    if (++links > 40) return path;
    if (isAbsolute(target)) at = parse(target).root;
    todo.unshift(...target.split(sep));
  }
  // The copy, or a folder it is in: its open part is under that.
  return inOrAt(at, copy) ? at : null;
}

/**
 * What a build must not change in its copy, under each name the copy goes by. Throws when a link in
 * those folders leads to where the agent can write: what is found there would count as theirs.
 */
export function closedPaths(copy: string): string[] {
  const real = realpathSync(copy);
  const closed = CLOSED.map((name) => join(real, name));
  const look = (path: string) => {
    const kind = lstatSync(path, { throwIfNoEntry: false });
    if (kind?.isDirectory()) for (const name of readdirSync(path)) look(join(path, name));
    if (!kind?.isSymbolicLink()) return;
    const open = wayThrough(path, real, closed);
    if (open !== null) throw new NotForAntigravity(`In this repository ${relative(real, path)} leads to ${relative(real, open) || 'the whole repository'}. Agents start programs from there, outside of a sandbox, and Antigravity could change them, so it does not build here.`);
  };
  for (const path of closed) if (basename(path) !== '.git') look(path);
  const paths = [...new Set([...closed, ...CLOSED.map((name) => join(copy, name))])];
  if (paths.some((p) => RULE_SIGNS.test(p))) throw new NotForAntigravity(`Antigravity cannot be kept out of a part of ${copy}: the folder's name has a sign in it that its rules cannot name.`);
  return paths;
}

type ArgsOf = Pick<RunSpec, 'prompt' | 'resume' | 'sessionId' | 'model' | 'cwd' | 'readable'>;

/** The CLI's arguments for one run. */
export function antigravityArgs(run: ArgsOf): string[] {
  const permissions = {
    deny: ['mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', ...closedPaths(run.cwd).map((path) => `write_file(${path})`)],
    allow: (run.readable ?? []).filter((path) => !RULE_SIGNS.test(path)).map((path) => `read_file(${path})`),
  };
  const args = ['-p', run.prompt, '--output-format', 'stream-json', '--json-schema', BUILD_SCHEMA, '--sandbox', '--mode', 'auto', '--no-server', '--settings', JSON.stringify({ permissions })];
  if (run.model) args.push('--model', run.model);
  if (run.resume) args.push('--resume', run.sessionId);
  return args;
}

/** Its tools, by the names of Claude's: the feed knows those, and what of them must not be shown. */
const TOOLS: Record<string, string> = {
  run_command: 'Bash',
  read_file: 'Read',
  view_file: 'Read',
  edit_file: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'Edit',
  sed_file: 'Edit',
  write_file: 'Write',
  write_to_file: 'Write',
  grep_search: 'Grep',
  find_by_name: 'Glob',
};
const FIELDS: Record<string, string> = { CommandLine: 'command', Path: 'file_path', AbsolutePath: 'file_path', TargetFile: 'file_path', SearchPath: 'path', Query: 'pattern', Pattern: 'pattern' };

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const ERROR_MAX = 600;

/** Takes the CLI's output a line at a time, keeps what the runner needs, and passes it on in the shape of Claude's events. */
export function antigravityReader(onEvent?: (event: Record<string, unknown>) => void): { line(raw: string): void; facts(): StreamFacts } {
  let init = false;
  let session: string | undefined;
  let error: string | null = null;
  let structured: unknown;
  const called = new Set<string>();
  const said = new Map<number, string>();

  const tell = (type: 'assistant' | 'user', block: Record<string, unknown>) => {
    try {
      onEvent?.({ type, message: { content: [block] } });
    } catch {
      // the feed is a convenience: the run goes on
    }
  };
  const text = (value: string) => {
    if (value.trim()) tell('assistant', { type: 'text', text: value.trim() });
  };

  const step = (s: Record<string, any>) => {
    const index = Number(s.step_index);
    if (s.step_type === 'agent_response') {
      if (typeof s.text_delta === 'string') said.set(index, (said.get(index) ?? '') + s.text_delta);
      if (s.state !== 'DONE') return;
      const whole = said.get(index) ?? '';
      said.delete(index);
      // The fixed fields come again with the result.
      if (!whole.trimStart().startsWith('{"outcome"')) text(whole);
      return;
    }
    if (s.step_type !== 'tool' && s.step_type !== 'subagent') return;
    const id = `step-${index}`;
    const raw = str(s.tool_name) || 'tool';
    if (!called.has(id)) {
      called.add(id);
      const input: Record<string, unknown> = {};
      const given = isObject(s.tool_info?.parameters) ? s.tool_info.parameters : {};
      for (const [k, v] of Object.entries(given)) input[FIELDS[k] ?? k] = v;
      const agent = Array.isArray(s.subagent_info?.subagents) ? s.subagent_info.subagents[0] : null;
      tell('assistant', { type: 'tool_use', id, name: agent ? 'Task' : (TOOLS[raw] ?? raw), input: agent ? { description: str(agent.role) } : input });
    }
    if (s.state !== 'DONE' && s.state !== 'ERROR') return;
    const failure = s.state === 'ERROR' ? str(s.tool_info?.error?.message) || 'It failed.' : null;
    const output = str(s.tool_info?.output);
    const clean = output.replace(/^Command exited with code 0\.\s*(?:Command output:\n)?/, '');
    tell('user', { type: 'tool_result', tool_use_id: id, is_error: failure !== null || /^Command exited with code (?!0\.)/.test(output), content: failure ?? clean.replace(/\r\n/g, '\n').trimEnd() });
  };

  return {
    line(raw) {
      const trimmed = raw.trim();
      if (!trimmed.startsWith('{')) return;
      let e: unknown;
      try {
        e = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!isObject(e)) return;
      if (e.event === 'init') {
        init = true;
        if (typeof e.conversation_id === 'string' && e.conversation_id) session = e.conversation_id;
      } else if (e.event === 'step_update' && isObject(e.step_update)) step(e.step_update);
      else if (e.event === 'result' && isObject(e.result)) {
        const r = e.result;
        error = r.status === 'SUCCESS' ? null : str(r.error).trim() || `It ended with ${str(r.status) || 'an error'}.`;
        structured = r.structured_output;
        // What it would have to ask about ends a run that nobody watches.
        const denied = Array.isArray(r.denied_actions) ? [...new Set(r.denied_actions.map((a: unknown) => (isObject(a) ? str(a.display_name) || str(a.action) : '')).filter(Boolean))] : [];
        if (!error && !structured && denied.length) error = `Antigravity tried something that it may not do (${denied.join(', ')}), such as changing a file outside of the task's folder. That ends its run.`;
        if (isObject(structured)) text(str(structured.summary) || str(structured.why));
      }
    },
    facts: () => ({
      init,
      mcpConnected: null,
      signedOut: !init && /authentication (?:failed|required)|not signed in/i.test(error ?? ''),
      limitedUntil: null,
      error: error === null ? null : error.slice(0, ERROR_MAX),
      servers: [],
      ...(session !== undefined && { session }),
      ...(structured !== undefined && structured !== null && { structured }),
    }),
  };
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

export class AntigravityDriver implements AgentDriver {
  name = ANTIGRAVITY;
  config: AntigravityConfig;
  extraEnv: Record<string, string>;

  /** `env`: added to the CLI's environment (the tests' stand-in is told what to do this way). */
  constructor(config: AntigravityConfig, opts: { env?: Record<string, string> } = {}) {
    this.config = config;
    this.extraEnv = opts.env ?? {};
  }

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, ...this.extraEnv };
  }

  private ask(args: string[]): Promise<{ ok: boolean; out: string }> {
    return new Promise((done) => {
      execFile(this.config.command, args, { timeout: 30_000, env: this.env(), maxBuffer: 4_000_000 }, (error, stdout) => done({ ok: !error, out: stdout }));
    });
  }

  /** Is it there, and signed in? What its sign-in says has the owner's address in it, so only whether it is one is looked at. */
  async check(): Promise<{ ok: boolean; detail: string }> {
    const version = await versionOf(this.config.command, this.env());
    if (!version.ok || (await this.ask(['login', '--status'])).ok) return version;
    return { ok: false, detail: `Antigravity is signed out. Run ${this.config.command} login in a terminal.` };
  }

  /** The models it offers, by their short names; none when it does not say. */
  async models(): Promise<string[]> {
    const { ok, out } = await this.ask(['models']);
    if (!ok) return [];
    return out.split('\n').filter((l) => l.includes('\t')).map((l) => l.split('\t')[0].trim()).filter((id) => MODEL.test(id));
  }

  /**
   * When the limit that this model counts to is over (ms); null when it is not reached. Google's own
   * models have one limit, all others another; of a model that is not known, either counts.
   */
  async limitedUntil(model: string | null): Promise<number | null> {
    const { out } = await this.ask(['usage', '--json']);
    let groups: unknown;
    try {
      groups = JSON.parse(out)?.command?.data?.groups;
    } catch {
      return null;
    }
    const named = model ?? this.config.model ?? null;
    const prefix = named === null ? '' : named.startsWith('gemini') ? 'gemini-' : '3p-';
    let until: number | null = null;
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
        if (!str(b?.id).startsWith(prefix) || Number(b.remaining_fraction ?? 0) > 0) continue;
        const resets = Date.parse(str(b.reset_time));
        if (resets > Date.now()) until = Math.max(until ?? 0, resets);
      }
    }
    return until;
  }

  start(run: RunSpec): RunningAgent {
    const model = run.model ?? this.config.model ?? null;
    const agent = launch(this.config.command, antigravityArgs({ ...run, model }), { cwd: run.cwd, env: { ...this.env(), ...run.env }, logPath: run.logPath }, antigravityReader(run.onEvent));
    return {
      ...agent,
      // It does not say in its output that a limit stopped it: after a failed run it is asked.
      done: agent.done.then(async (end) => {
        if (end.facts.init && end.facts.error && end.signal === null) end.facts.limitedUntil = await this.limitedUntil(model);
        return end;
      }),
    };
  }
}
