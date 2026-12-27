// A stand-in for the `agy` CLI (Antigravity) in the runner's tests: the same arguments, and the same
// kind of event lines as the real one (1.6.4). What it does comes from the JSON file FAKE_AGY names:
//   record    a file that gets one JSON line for each start: the arguments, the folder, the session
//   runs      a list: what it does when it is started to build, one for each time (the last one again after that)
//               do        a command it runs first, in its folder
//               answer    the fixed fields it answers with; left out: none
//               wait      it never ends
//               error     it ends with this error; `early`: before its session starts
//   sessions  a file with the sessions it knows; one that is not there is not found
//   out       it is signed out
//   left      what is left of the limit, 0 to 1 (default 1), and `resets`: when it starts again
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

interface Run {
  do?: string;
  answer?: unknown;
  wait?: boolean;
  error?: string;
  early?: boolean;
}
const args = process.argv.slice(2);
const spec = JSON.parse(readFileSync(process.env.FAKE_AGY!, 'utf8')) as { record: string; sessions: string; runs?: Run[]; out?: boolean; left?: number; resets?: string };
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const print = (o: unknown) => process.stdout.write(`${JSON.stringify(o)}\n`);
const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

if (args[0] === '--version') {
  console.log('9.9.9');
  process.exit(0);
}
if (args[0] === 'login') {
  if (spec.out) console.error("Error: not signed in; run 'agy login' to sign in");
  else console.log('Signed in as someone@example.com (Google OAuth).');
  process.exit(spec.out ? 1 : 0);
}
if (args[0] === 'models') {
  console.log('Fetching available models...\ngemini-4-carbon-high\tGemini Carbon (High)\nclaude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)');
  process.exit(0);
}
if (args[0] === 'usage') {
  const group = (id: string, left: number) => ({ name: id, buckets: [{ id: `${id}-weekly`, window: 'weekly', remaining_fraction: 1 }, { id: `${id}-5h`, window: '5h', ...(left > 0 && { remaining_fraction: left }), ...(left < 1 && { reset_time: spec.resets }) }] });
  print({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [group('gemini', spec.left ?? 1), group('3p', 1)] } } });
  process.exit(0);
}

const resumed = flag('--resume');
const session = resumed ?? randomUUID();
const before = lines(spec.record).length;
appendFileSync(spec.record, `${JSON.stringify({ args, cwd: process.cwd(), prompt: flag('-p'), resumed, sessionId: session, pid: process.pid, stdinClosed: true, files: existsSync('.plandesk-task') ? execFileSync('find', ['.plandesk-task', '-type', 'f'], { encoding: 'utf8' }).trim().split('\n').sort() : [], tests: existsSync('.plandesk-task/tests.txt') ? readFileSync('.plandesk-task/tests.txt', 'utf8') : null })}\n`);
const fail = (error: string, id = session) => {
  print({ event: 'result', result: { conversation_id: id, status: 'ERROR', response: '', error, num_turns: 0, usage: {}, finished_reason: 'error' } });
  console.error(`error: ${error}`);
  process.exit(1);
};
if (spec.out) fail('authentication failed or timed out', '');
if (resumed && !lines(spec.sessions).includes(resumed)) fail(`conversation "${resumed}" not found`);
const run = spec.runs?.[Math.min(before, spec.runs.length - 1)] ?? {};
if (run.error && run.early) fail(run.error);
appendFileSync(spec.sessions, `${session}\n`);

const step = (index: number, more: Record<string, unknown>) => print({ event: 'step_update', step_update: { conversation_id: session, step_index: index, ...more } });
print({ event: 'init', conversation_id: session, init: { cwd: process.cwd(), tools: ['run_command'], permission_mode: 'request-review' } });
step(0, { state: 'DONE', step_type: 'user_input' });
if (run.do) {
  const parameters = { CommandLine: run.do };
  step(1, { state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters } });
  const output = execFileSync('/bin/sh', ['-c', run.do], { encoding: 'utf8' });
  step(1, { state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters, output: `Command exited with code 0.\n\nCommand output:\n${output}` } });
}
if (run.wait) setInterval(() => {}, 1000);
else if (run.error) fail(run.error);
else print({ event: 'result', result: { conversation_id: session, status: 'SUCCESS', response: run.answer ? JSON.stringify(run.answer) : '', num_turns: 1, ...(run.answer !== undefined && { structured_output: run.answer }), usage: { input_tokens: 100, output_tokens: 10, cache_read_tokens: 5 } } });
