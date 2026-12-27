// A stand-in for the `claude` CLI in the runner's tests. It takes the same arguments, prints the
// same kind of event lines, and (in the modes that do work) calls Plan desk's MCP tools the way an
// agent would. What it does is set by the FAKE_CLAUDE variable, a JSON object:
//   mode            work | nothing | hang | silent | crash | auth | limit | gone | nomcp   (default: nothing)
//   modeFile        a file whose text is the mode, read at each start: a test changes it between runs
//   byConfigDir     the mode for a profile, by its CLAUDE_CONFIG_DIR ('' for the default profile); it comes first
//   server          Plan desk's address, for `work`
//   record          a file that gets one JSON line for each start: the arguments, the folder, the environment
//   resetsAt        for `limit`: when the limit is over, in epoch seconds
//   prUrl           for `work`: the pull request the build is handed in with
//   ignoreSettings  for `work`: the hooks of `--settings` are not run, as when the CLI finds the file invalid
//   commitsLate     for `work`: one more commit after the hand-in, as an agent may
//   then            for `work`: a command to run after the hand-in
//   reviews         a file with a list: what it answers when it is started for a review, one for each time (the last
//                   one again after that). `verdict`: the fixed fields; `do`: a command it runs before; `wait`: it never ends
//   noCommit        for `work`: the build changes nothing in the repository
//   said            for `names`: the text the model answers with
// What `preview-setup` asks is answered from the folder FAKE_PREVIEW names, whatever the mode: its
// answers.json is a list of forms, one for each time it is asked (`{ wait: true }`: never; `{ error }`:
// it failed; `{ text }`: words instead of the form), and asked.jsonl gets the arguments and the folder.
// `gone` is a session store that lost everything: a resumed session is not found, a new one works.
// `nomcp` is a profile whose connection to Plan desk failed: the session starts, and nothing gets done.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const spec = JSON.parse(process.env.FAKE_CLAUDE || '{}') as {
  mode?: string;
  modeFile?: string;
  byConfigDir?: Record<string, string>;
  server?: string;
  record?: string;
  resetsAt?: number;
  prUrl?: string;
  ignoreSettings?: boolean;
  commitsLate?: boolean;
  noCommit?: boolean;
  reviews?: string;
  then?: string;
  said?: string;
};
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const prompt = flag('-p') ?? '';
const resumed = flag('--resume');
const sessionId = resumed ?? flag('--session-id') ?? 'no-session';
const say = (event: Record<string, unknown>) => process.stdout.write(JSON.stringify({ ...event, session_id: sessionId }) + '\n');

if (args[0] === '--version') {
  console.log('9.9.9 (fake Claude Code)');
  process.exit(0);
}

if (process.env.FAKE_PREVIEW && args.includes('--json-schema')) {
  // As the real one: it knows no other draft than the one it checks with.
  const { $schema } = JSON.parse(args[args.indexOf('--json-schema') + 1]) as { $schema?: string };
  if ($schema && !$schema.startsWith('http://json-schema.org/draft-07/')) {
    process.stderr.write(`Error: --json-schema is not a valid JSON Schema: no schema with key or ref "${$schema}"\n`);
    process.exit(1);
  }
  const [asked, answers] = ['asked.jsonl', 'answers.json'].map((f) => join(process.env.FAKE_PREVIEW!, f));
  const before = existsSync(asked) ? readFileSync(asked, 'utf8').split('\n').length - 1 : 0;
  appendFileSync(asked, JSON.stringify({ args, prompt, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null, pid: process.pid }) + '\n');
  const all = JSON.parse(readFileSync(answers, 'utf8')) as Record<string, unknown>[];
  const answer = all[Math.min(before, all.length - 1)];
  if (answer.wait) await new Promise((r) => setTimeout(r, 60_000));
  const form = { found: true, summary: '', creates: [], command: '', address: '', reason: '', ...answer };
  const said = 'error' in answer ? { is_error: true, result: answer.error } : 'text' in answer ? { is_error: false, result: answer.text } : { is_error: false, result: JSON.stringify(form), structured_output: form };
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', ...said }) + '\n');
  process.exit('error' in answer ? 1 : 0);
}

// A pipe that nobody closes never ends; /dev/null ends at once.
const stdinClosed = await new Promise<boolean>((resolve) => {
  process.stdin.on('end', () => resolve(true));
  process.stdin.on('error', () => resolve(true));
  process.stdin.resume();
  setTimeout(() => resolve(false), 400).unref();
});
process.stdin.pause();

// One line for each start. It is written once the session is open (or just before an end that
// comes sooner), so a test that has seen the line can stop the run and still find its session.
const record = () => {
  if (!spec.record) return;
  appendFileSync(
    spec.record,
    JSON.stringify({ args, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null, stdinClosed, sessionId, resumed: resumed !== null, pid: process.pid }) + '\n',
  );
};

const result = (more: Record<string, unknown>) =>
  say({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', permission_denials: [], result: 'Done.', ...more });

const mode =
  spec.byConfigDir?.[process.env.CLAUDE_CONFIG_DIR ?? ''] ||
  (spec.modeFile && existsSync(spec.modeFile) ? readFileSync(spec.modeFile, 'utf8').trim() : '') ||
  spec.mode ||
  'nothing';

if (mode === 'crash') {
  // Ends before anything started, as after an update that no longer knows a flag.
  record();
  process.stderr.write("error: unknown option '--permission-prompts'\n");
  process.exit(1);
}

// Hook events come before the init event, as in the real CLI.
say({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' });
say({ type: 'system', subtype: 'hook_response', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', exit_code: 0, outcome: 'success' });

if (mode === 'silent') {
  // Started, and no session yet.
  record();
  await new Promise((r) => setTimeout(r, 60_000));
}

if (mode === 'gone' && resumed) {
  record();
  say({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'error', result: `No conversation found with session ID: ${resumed}` });
  process.exit(1);
}

say({
  type: 'system',
  subtype: 'init',
  cwd: process.cwd(),
  // A review is started with none.
  mcp_servers: args.includes('--json-schema') ? [] : [{ name: 'pm', status: mode === 'nomcp' ? 'failed' : 'connected', source: 'dynamic' }],
  model: flag('--model') ?? 'claude-sonnet-5-5',
  permissionMode: flag('--permission-mode') ?? 'default',
});
record();

if (mode === 'names') {
  // A one-shot answer: what `names` asks for, as the real CLI prints it with --output-format json.
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: spec.said ?? '' }) + '\n');
  process.exit(0);
}

if (mode === 'auth') {
  say({ type: 'assistant', error: 'authentication_failed', is_api_error_message: true, api_error_params: { login_expired: true } });
  result({ is_error: true, terminal_reason: 'api_error', result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again.' });
  process.exit(1);
}

if (mode === 'limit') {
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: spec.resetsAt ?? Math.floor(Date.now() / 1000) + 3600, rateLimitType: 'five_hour' } });
  say({ type: 'assistant', error: 'rate_limit', is_api_error_message: true });
  result({ is_error: true, terminal_reason: 'api_error', result: "You've hit your limit." });
  process.exit(1);
}

if (args.includes('--json-schema')) {
  const all = JSON.parse(readFileSync(spec.reviews!, 'utf8')) as { verdict?: Record<string, unknown>; do?: string; wait?: boolean }[];
  const count = `${spec.reviews!}.count`;
  const before = existsSync(count) ? Number(readFileSync(count, 'utf8')) : 0;
  writeFileSync(count, String(before + 1));
  const now = all[Math.min(before, all.length - 1)];
  if (now.do) execFileSync('sh', ['-c', now.do], { stdio: 'ignore' });
  if (now.wait) await new Promise((r) => setTimeout(r, 60_000));
  result(now.verdict ? { result: JSON.stringify(now.verdict), structured_output: now.verdict } : { result: 'It looks fine to me.' });
  process.exit(0);
}

if (mode === 'hang') {
  // Works "forever": until the runner stops it.
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

if (mode === 'work' || mode === 'gone') {
  // What the real CLI prints of a turn: thinking (with showThinkingSummaries), text and a tool call, then its answer.
  say({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Reading the task.', signature: 'fake' },
        { type: 'text', text: 'Starting.' },
        { type: 'tool_use', id: 'toolu_fake_1', name: 'Bash', input: { command: 'echo hi', description: 'Say hi' } },
      ],
    },
  });
  say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake_1', content: 'hi', is_error: false }] } });
  const taskId = Number(prompt.match(/^Task: #(\d+)/m)?.[1]);
  const step = prompt.match(/^Step: (.*)$/m)?.[1] ?? '';
  const client = new Client({ name: 'fake-claude', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${spec.server}/mcp`)));
  const call = async (name: string, input: Record<string, unknown>) => {
    const res = (await client.callTool({ name, arguments: input })) as { isError?: boolean; content: { type: string; text?: string }[] };
    const text = res.content.map((c) => c.text ?? '').join('\n');
    say({ type: 'user', tool: name, is_error: !!res.isError, text: text.slice(0, 300) });
    if (res.isError) throw new Error(`${name}: ${text}`);
    return text;
  };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: process.cwd(), encoding: 'utf8' }).trim();
  /** Runs the PreToolUse hooks of `--settings` for a tool call, as the CLI does. Gives what a hook that refused said; null when none did. */
  const refusedByHook = (tool: string, input: Record<string, unknown>): string | null => {
    const file = flag('--settings');
    if (!file || spec.ignoreSettings) return null;
    const settings = JSON.parse(readFileSync(file, 'utf8')) as { hooks?: { PreToolUse?: { matcher: string; hooks: { command: string; onFailure?: string }[] }[] } };
    for (const entry of settings.hooks?.PreToolUse ?? []) {
      if (!new RegExp(entry.matcher).test(tool)) continue;
      for (const hook of entry.hooks) {
        const ran = spawnSync('sh', ['-c', hook.command], {
          cwd: process.cwd(),
          input: JSON.stringify({ session_id: sessionId, hook_event_name: 'PreToolUse', tool_name: tool, cwd: process.cwd(), tool_input: input }),
          encoding: 'utf8',
        });
        if (ran.status === 2 || (ran.status !== 0 && hook.onFailure === 'block')) return ran.stderr.trim() || `the hook ended with code ${ran.status}`;
      }
    }
    return null;
  };
  try {
    if (/claim_task/.test(step)) {
      await call('claim_task', { task_id: taskId });
      await call('submit_plan', { task_id: taskId, plan: '1. Add the file.\n2. Test it.', questions: [] });
    } else if (/submit_plan/.test(step) && !/^(The user sent you a message on this task|Implement the accepted plan|Your work came back|Finish this task yourself)/.test(step)) {
      await call('submit_plan', { task_id: taskId, plan: '1. Add the file.\n2. Test it.', questions: [], changes: 'Changed as asked.' });
    } else if (/^The user sent you a message on this task/.test(step)) {
      // Read, and nothing to do about it: the build is handed in as it is.
      await call('get_task', { task_id: taskId });
      await call('submit_for_review', { task_id: taskId, summary: 'Read it.', test_steps: [], branch: git('rev-parse', '--abbrev-ref', 'HEAD') });
    } else if (/start_implementation|Implement the accepted plan|Your work came back|Finish this task yourself/.test(step)) {
      const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
      // A build that an earlier run began is not begun again.
      if (/start_implementation/.test(step)) await call('start_implementation', { task_id: taskId, branch, worktree_path: process.cwd() });
      if (!spec.noCommit) writeFileSync(join(process.cwd(), `task-${taskId}.txt`), `built by the fake agent\n`);
      // What it was sent back for is put right by this file: a test command can ask for it.
      if (/Your work came back|Finish this task yourself/.test(step)) appendFileSync(join(process.cwd(), 'fixed.txt'), `${step.slice(0, 20)}\n`);
      git('add', '.');
      if (git('status', '--porcelain')) git('commit', '-q', '-m', `task ${taskId}`);
      const handIn = {
        task_id: taskId,
        summary: 'Added the file.',
        test_steps: [{ action: 'Open the file', expected: 'It says it was built by the fake agent' }],
        branch,
        commit_sha: git('rev-parse', 'HEAD'),
        ...(spec.prUrl ? { pr_url: spec.prUrl } : {}),
      };
      const refused = refusedByHook('mcp__pm__submit_for_review', handIn);
      // A real agent would now put right what the hook says. This one gives up: the step stays open.
      if (refused !== null) say({ type: 'user', tool: 'submit_for_review', is_error: true, text: `Blocked by a hook: ${refused}`.slice(0, 600) });
      else await call('submit_for_review', handIn);
      if (spec.then) execFileSync('sh', ['-c', spec.then], { stdio: 'ignore' });
      if (spec.commitsLate) {
        writeFileSync(join(process.cwd(), 'late.txt'), 'after the hand-in\n');
        git('add', '.');
        git('commit', '-q', '-m', 'one more thing');
      }
    }
  } catch (e) {
    result({ is_error: true, terminal_reason: 'error', result: (e as Error).message });
    process.exit(1);
  } finally {
    await client.close().catch(() => {});
  }
}

result({});
process.exit(0);
