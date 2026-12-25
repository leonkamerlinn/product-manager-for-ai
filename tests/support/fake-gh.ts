// A stand-in for GitHub's `gh` CLI in the runner's tests. As a command it answers
// `gh pr view <url> --json state` from a file, `gh pr list --head`, `gh pr create`, `gh auth status`
// and `gh --version`; as a module it gives a test the command and the means to say what state a pull
// request is in.
import { appendFileSync, chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
type State = 'OPEN' | 'MERGED' | 'CLOSED';

/** Writes a `gh` command into `dir`. `set` says what GitHub knows of a pull request (null: nothing); `calls` lists what was asked. */
export function fakeGh(dir: string): { command: string; set(url: string, state: State | null): void; signOut(): void; heads(byBranch: Record<string, string>): void; calls(): string[][] } {
  const command = join(dir, 'gh');
  const states = join(dir, 'gh-states.json');
  const log = join(dir, 'gh-calls.jsonl');
  writeFileSync(command, `#!/bin/sh\nFAKE_GH_DIR='${dir}' exec "${process.execPath}" --disable-warning=ExperimentalWarning "${SELF}" "$@"\n`);
  chmodSync(command, 0o755);
  writeFileSync(states, '{}');
  return {
    command,
    set(url, state) {
      const all = JSON.parse(readFileSync(states, 'utf8')) as Record<string, State>;
      if (state) all[url] = state;
      else delete all[url];
      writeFileSync(states, JSON.stringify(all));
    },
    /** Each branch's newest commit, as a pull request says it. */
    heads: (byBranch) => writeFileSync(join(dir, 'gh-heads.json'), JSON.stringify(byBranch)),
    signOut: () => writeFileSync(join(dir, 'gh-signed-out'), ''),
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as string[])
        : [],
  };
}

function main(): number {
  const dir = process.env.FAKE_GH_DIR!;
  const args = process.argv.slice(2);
  appendFileSync(join(dir, 'gh-calls.jsonl'), JSON.stringify(args) + '\n');
  if (args[0] === '--version') {
    console.log('gh version 2.99.0 (fake)');
    return 0;
  }
  if (args[0] === 'auth' && args[1] === 'status') {
    if (existsSync(join(dir, 'gh-signed-out'))) {
      console.error('You are not logged into any GitHub hosts. To log in, run: gh auth login');
      return 1;
    }
    console.log('github.com\n  ✓ Logged in to github.com account someone (keyring)');
    return 0;
  }
  if (args[0] === 'pr' && args[1] === 'view') {
    const state = (JSON.parse(readFileSync(join(dir, 'gh-states.json'), 'utf8')) as Record<string, State>)[args[2]];
    if (!state) {
      console.error('GraphQL: Could not resolve to a PullRequest with the number of 0. (repository.pullRequest)');
      return 1;
    }
    console.log(JSON.stringify({ state }));
    return 0;
  }
  const given = (name: string) => args[args.indexOf(name) + 1] ?? '';
  const opened = join(dir, 'gh-opened.json');
  const all = existsSync(opened) ? (JSON.parse(readFileSync(opened, 'utf8')) as Record<string, string>[]) : [];
  if (args[0] === 'pr' && args[1] === 'list') {
    const heads = existsSync(join(dir, 'gh-heads.json')) ? (JSON.parse(readFileSync(join(dir, 'gh-heads.json'), 'utf8')) as Record<string, string>) : {};
    console.log(JSON.stringify(all.filter((p) => p.headRefName === given('--head')).map((p) => ({ ...p, headRefOid: heads[p.headRefName] ?? '' }))));
    return 0;
  }
  if (args[0] === 'pr' && args[1] === 'create') {
    const url = `https://github.com/${given('--repo')}/pull/${all.length + 1}`;
    writeFileSync(opened, JSON.stringify([...all, { url, number: all.length + 1, state: 'OPEN', headRefName: given('--head'), title: given('--title'), body: given('--body'), base: given('--base') }]));
    console.log(`Creating pull request\n${url}`);
    return 0;
  }
  console.error(`unknown command "${args.join(' ')}" for the fake gh`);
  return 1;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
if (process.argv[1] && real(process.argv[1]) === real(SELF)) process.exit(main());
