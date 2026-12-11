// A stand-in for the `claude` CLI in the runner's tests. It takes the same arguments, prints the
// same kind of event lines, and (in the modes that do work) calls Plan desk's MCP tools the way an
// agent would. What it does is set by the FAKE_CLAUDE variable, a JSON object:
//   mode      work | nothing | hang | crash | auth | limit | gone      (default: nothing)
//   modeFile  a file whose text is the mode, read at each start: a test changes it between runs
//   server    Plan desk's address, for `work`
//   record  a file that gets one JSON line for each start: the arguments, the folder, the environment
//   resetsAt  for `limit`: when the limit is over, in epoch seconds
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const args = process.argv.slice(2);
const spec = JSON.parse(process.env.FAKE_CLAUDE || '{}') as { mode?: string; modeFile?: string; server?: string; record?: string; resetsAt?: number };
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

const mode = (spec.modeFile && existsSync(spec.modeFile) ? readFileSync(spec.modeFile, 'utf8').trim() : '') || spec.mode || 'nothing';

if (mode === 'crash') {
  // Ends before anything started, as after an update that no longer knows a flag.
  record();
  process.stderr.write("error: unknown option '--permission-prompts'\n");
  process.exit(1);
}

// Hook events come before the init event, as in the real CLI.
say({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' });
say({ type: 'system', subtype: 'hook_response', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', exit_code: 0, outcome: 'success' });

if (mode === 'gone' && resumed) {
  record();
  say({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'error', result: `No conversation found with session ID: ${resumed}` });
  process.exit(1);
}

say({
  type: 'system',
  subtype: 'init',
  cwd: process.cwd(),
  mcp_servers: [{ name: 'pm', status: 'connected', source: 'dynamic' }],
  model: flag('--model') ?? 'claude-sonnet-5-5',
  permissionMode: flag('--permission-mode') ?? 'default',
});
record();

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

if (mode === 'hang') {
  // Works "forever": until the runner stops it.
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

if (mode === 'work') {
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
  try {
    if (/claim_task/.test(step)) {
      await call('claim_task', { task_id: taskId });
      await call('submit_plan', { task_id: taskId, plan: '1. Add the file.\n2. Test it.', questions: [] });
    } else if (/submit_plan/.test(step)) {
      await call('submit_plan', { task_id: taskId, plan: '1. Add the file.\n2. Test it.', questions: [], changes: 'Changed as asked.' });
    } else if (/start_implementation|Implement the accepted plan/.test(step)) {
      const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
      await call('start_implementation', { task_id: taskId, branch, worktree_path: process.cwd() });
      writeFileSync(join(process.cwd(), `task-${taskId}.txt`), `built by the fake agent\n`);
      git('add', '.');
      git('commit', '-q', '-m', `task ${taskId}`);
      await call('submit_for_review', {
        task_id: taskId,
        summary: 'Added the file.',
        test_steps: [{ action: 'Open the file', expected: 'It says it was built by the fake agent' }],
        branch,
        commit_sha: git('rev-parse', 'HEAD'),
      });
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
