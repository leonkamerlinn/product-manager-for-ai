// How a project starts, asked of Claude, which reads it once. It can only read, and what it answers
// is a suggestion: the desktop app shows it, and the owner starts it.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { onThisMac, type DriverConfig } from './config.ts';
import { databasesElsewhere, filesOf, withoutSecrets } from './databases.ts';
import { ClaudeDriver } from './drivers.ts';
import { whoHas } from './ports.ts';
import { secretPaths } from './secretFiles.ts';

const form = z.object({
  /** There is something to start that shows a page. */
  found: z.boolean(),
  summary: z.string(),
  /** What the command makes on this Mac that stays, each in words. */
  creates: z.array(z.string()),
  command: z.string(),
  address: z.string(),
  /** Why there is nothing to start, or what is wrong. */
  reason: z.string(),
});
export type PreviewAnswer = z.infer<typeof form>;

/** A command that did not work. `last`: it was the third, and Claude then only says what is wrong. */
export interface Tried {
  command: string;
  address: string | null;
  happened: string;
  output: string;
  last: boolean;
}

const OUTPUT_MAX = 6000;
const LIMIT_MS = 5 * 60_000;

const RULES = `The rules for the command:
- Everything is local. Databases only on this Mac (127.0.0.1 or localhost), never the address of a server, never cloud credentials. What needs a key that is not here stays off or gets a made-up local value.
- The variables it sets for the app are set with \`export\` at its start, before anything else runs, so that they hold for every step.
- It is safe to run again and again, also in a fresh clone of the project: create the database only when it is missing, run the migrations each time only when that is safe, install packages only when they are missing or older than the lockfile.
- It stays in the foreground, and ending it ends everything it started. A helper process in the background is fine when the last one stays in the foreground.
- It listens on this Mac only where the project lets you choose.
- One local database for the project, called DATABASE. One that is there already is used, never emptied or dropped.
- No sudo, no global installs, no git commands, no deploys, nothing deleted.
- It uses only what is on this Mac.
- It changes no file that git tracks: packages are installed from the lockfile (npm ci, not npm install).
- An option given to an npm script after \`--\` does not reach a script that this one calls: call the tool itself then.
- Secret files (.env, keys, credentials) are not yours to read, and you do not need them.`;

const FORM = `The form:
- found: true when there is something to start that shows a page.
- summary: one short sentence in plain words on what starts.
- creates: what the command makes on this Mac that stays, besides installed packages (a database, a role), each in plain words. Empty when nothing.
- command: the whole command. Empty when found is false.
- address: the full http address of the page a person looks at, once it runs. Empty when found is false.
- reason: when found is false, one sentence on why there is nothing to start. Otherwise empty.`;

const ownersShell = () => process.env.SHELL || userInfo().shell || '/bin/zsh';

const said = (command: string, args: string[], env: NodeJS.ProcessEnv, timeout = 5000) =>
  new Promise<string | null>((done) => {
    execFile(command, args, { env, timeout }, (error, stdout) => done(error ? null : stdout.trim())).stdin?.end();
  });

const TOOLS = 'npm pnpm yarn bun deno python3 uv poetry pipenv ruby bundle go cargo java mvn gradle php composer dotnet mix psql createdb mysql mongosh redis-cli sqlite3 curl lsof'.split(' ');
const STORES: [string, number][] = [['MySQL', 3306], ['Redis', 6379], ['MongoDB', 27017]];
/** Programs that hold a port here for a server elsewhere. */
const TUNNEL = /^(?:ssh|autossh|gcloud|kubectl|cloud[-_]sql|python)/i;

/** What a command can use here: the tools that the owner's shell finds, and the databases that answer. */
async function onThisMacIs(): Promise<string> {
  const PATH = /^PATH=(.*)$/m.exec((await said(ownersShell(), ['-l', '-c', 'env'], process.env, 10_000)) ?? '')?.[1] ?? process.env.PATH ?? '';
  const env = { ...process.env, PATH, PGCONNECT_TIMEOUT: '3' };
  const has = (tool: string) =>
    PATH.split(':').some((dir) => {
      try {
        accessSync(join(dir, tool), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  const [here, not] = [TOOLS.filter(has), TOOLS.filter((t) => !has(t))];
  const user = userInfo().username;
  const rights = () => said('psql', ['-h', '127.0.0.1', '-p', '5432', '-U', user, '-d', 'postgres', '-w', '-tAc', 'select rolsuper or rolcreatedb, rolsuper or rolcreaterole from pg_roles where rolname = current_user'], env);
  const [node, docker, postgres, may, ...stores] = await Promise.all([
    has('node') ? said('node', ['--version'], env) : null,
    has('docker') ? said('docker', ['info', '--format', '{{.ServerVersion}}'], env) : null,
    whoHas(5432),
    has('psql') ? rights() : null,
    ...STORES.map(([, port]) => whoHas(port)),
  ]);
  const lines = [
    `On this Mac: ${[...(node ? [`node ${node.replace(/^v/, '')}`] : []), ...(has('docker') ? [docker ? 'docker (running)' : 'docker (not running)'] : []), ...here].join(', ')}. Not here: ${[...(node ? [] : ['node']), ...(has('docker') ? [] : ['docker']), ...not].join(', ')}.`,
  ];
  const tunnel = (who: { name: string } | null) => who !== null && TUNNEL.test(who.name);
  if (!postgres) lines.push('Postgres does not answer on 127.0.0.1:5432.');
  else if (tunnel(postgres)) lines.push(`What answers on 127.0.0.1:5432 leads to a server elsewhere (${postgres.name}): never use that port.`);
  else {
    const [databases, roles] = (may ?? '').split('|').map((r) => r === 't');
    const rightsOf = may === null ? `does not let the user "${user}" in without a password` : databases ? `lets the user "${user}" create ${roles ? 'roles and databases' : 'databases'} without a password` : `lets the user "${user}" in without a password, and not create databases`;
    lines.push(`Postgres runs on 127.0.0.1:5432 and ${rightsOf}.`);
  }
  STORES.forEach(([name, port], i) => {
    if (stores[i] && !tunnel(stores[i])) lines.push(`${name} answers on 127.0.0.1:${port}.`);
  });
  return lines.join(' ');
}

async function promptFor(o: { project: string; folder: string; tried: Tried | null }): Promise<string> {
  const { project, folder, tried } = o;
  const database = project.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'preview';
  const lead = [...new Set(databasesElsewhere(folder, '').map((e) => e.name))];
  const parts = [
    'You are setting up the Preview of a project: one shell command that starts it on this Mac, and the address of its page. ' +
      `The project is called "${project}", and it is in the current folder, whatever that folder is called. ` +
      'Read it (README, package.json and the like, compose files, example env files, the code that reads settings) and answer in the given form. ' +
      'You can only read: nothing you write in the answer runs before the owner has read it and pressed Start.',
    `The command is run by \`${ownersShell()} -l -c\` in the project's folder. ${RULES.replace('DATABASE', `"${database}"`)}`,
    await onThisMacIs(),
  ];
  if (lead.length) parts.push(`The project's env files set these to a database that is not on this Mac: ${lead.join(', ')}. The command must set each of them with \`export\` to a local value itself (or to an empty one, when the app then does without), so that what the files say is not used: ${lead.join(', ')}.`);
  parts.push(FORM);
  if (tried) {
    const output = withoutSecrets(tried.output.slice(-4 * OUTPUT_MAX), folder, tried.command).slice(-OUTPUT_MAX);
    parts.push(
      (tried.last
        ? 'Commands of yours were tried three times and did not work. Give no other one: answer `found: false`, and say in `reason`, in one or two sentences for the owner of this Mac, what is wrong and what they can do.'
        : 'This command was tried and did not work. Give one that does. Say in `summary`, in at most two short sentences, what was wrong and what you changed.') +
        `\nThe command:\n${withoutSecrets(tried.command, folder, tried.command)}\nThe address: ${tried.address ?? 'the first one it prints'}\nWhat happened: ${tried.happened}\nThe end of its output:\n${output}`,
    );
  }
  return parts.join('\n\n');
}

/** What Claude is refused. Names of files that keep secrets anywhere, and those that are in this folder by their paths. */
function refused(folder: string): string[] {
  const anywhere = ['.env', '*.env', '.env.local', '.env.dev', '.env.prod', '.env.*.local', '.env.development', '.env.production', '.env.staging', '.env.test', '.envrc', '.dev.vars', '*.pem', '*.key', '*.p8', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', '.npmrc', '.netrc', '.pgpass', '.git-credentials', 'credentials.json', 'secrets.json', 'secrets.yml', 'secrets.yaml', 'secrets.toml', '*service-account*.json', '*service_account*.json', '*.tfstate', '*.tfvars', '.git/**'];
  const here = secretPaths(filesOf(folder, true)).slice(0, 1000).map((path) => path.replace(/[\\*?[\]{}!]/g, '\\$&'));
  return [...new Set([...anywhere, ...here])].map((path) => `Read(**/${path})`);
}

const unusable = (why: string) => new Error(`Claude's answer could not be used: ${why}.`);

interface Result {
  type?: string;
  is_error?: boolean;
  result?: unknown;
  structured_output?: unknown;
}

/** What Claude's program printed: one result, or a list with one in it. */
function resultIn(stdout: string): Result | null {
  for (const line of stdout.split('\n')) {
    try {
      const read = JSON.parse(line) as Result | Result[];
      const found = (Array.isArray(read) ? read : [read]).find((e) => e?.type === 'result');
      if (found) return found;
    } catch {
      // Not a line of its answer.
    }
  }
  return null;
}

function usable(answer: PreviewAnswer): PreviewAnswer {
  const { found, creates } = answer;
  const [summary, command, reason] = [answer.summary.trim(), answer.command.trim(), answer.reason.trim()];
  if (!found) return { found, summary: '', creates: [], command: '', address: '', reason: reason || summary || 'Claude found nothing to start.' };
  if (!command) throw unusable('it gave no command');
  const address = answer.address.trim().replace(/^(https?:\/\/)0\.0\.0\.0(?=[:/]|$)/, '$1localhost');
  if (!onThisMac(address)) throw unusable(`its page (${address.slice(0, 200) || 'none'}) is not on this Mac`);
  return { found, summary, creates: creates.map((c) => c.trim()).filter(Boolean), command, address, reason: '' };
}

export const inWords = (ms: number) => {
  const [n, unit] = ms < 60_000 ? [Math.max(1, Math.round(ms / 1000)), 'second'] : [Math.round(ms / 60_000), 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

/** Asks the account's Claude how the project in the folder starts. It reads there and nowhere else, and starts nothing. */
export async function howItStarts(driver: DriverConfig, o: { project: string; folder: string; tried: Tried | null; signal?: AbortSignal; timeoutMs?: number }): Promise<PreviewAnswer> {
  const timeout = o.timeoutMs ?? LIMIT_MS;
  const args = [
    '-p',
    await promptFor(o),
    '--model',
    'sonnet',
    '--output-format',
    'json',
    '--json-schema',
    // The CLI knows no other draft than this one.
    JSON.stringify(z.toJSONSchema(form, { target: 'draft-7' })),
    '--no-session-persistence',
    // With --allowedTools it could read outside the folder too: these, and nobody to ask for more.
    '--tools',
    'Read,Glob,Grep',
    '--permission-mode',
    'dontAsk',
    // Nothing of the project's own is loaded: no hooks, no settings, no tool servers, no commands.
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--disable-slash-commands',
    '--settings',
    JSON.stringify({ permissions: { deny: refused(o.folder) } }),
  ];
  if (o.signal?.aborted) throw new Error('Stopped.');
  const env = new ClaudeDriver('preview', driver, { serverUrl: '' }).env();
  return new Promise((done, fail) => {
    const child = execFile(driver.command, args, { env, cwd: o.folder, timeout, signal: o.signal, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (o.signal?.aborted) return fail(new Error('Stopped.'));
      if (error?.killed) return fail(new Error(`Claude took longer than ${inWords(timeout)}.`));
      const answer = resultIn(stdout);
      if (!answer || answer.is_error) {
        // Never the error's own message: it holds the whole command line.
        const why = error?.code === 'ENOENT' ? `${basename(driver.command)} is not installed or not on the PATH.` : (typeof answer?.result === 'string' && answer.result) || stderr.trim().split('\n').pop() || 'it gave no answer.';
        return fail(new Error(`Claude could not read the project: ${why.replace(/\s+/g, ' ').trim().slice(0, 300)}`));
      }
      const read = form.safeParse(answer.structured_output);
      if (!read.success) return fail(unusable('it did not fill in the form'));
      try {
        done(usable(read.data));
      } catch (e) {
        fail(e as Error);
      }
    });
    // Nothing comes on standard input: the CLI would wait three seconds for it.
    child.stdin?.end();
  });
}
