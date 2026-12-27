// A stand-in for GitHub's `gh` CLI in the runner's tests. As a command it answers
// `gh pr view <url> --json state` from a file, `gh pr list --head`, `gh pr create`, `gh auth status`,
// `gh --version`, the calls of `gh api` that Plan desk makes and `gh repo clone`; as a module it
// gives a test the command and the means to say what state a pull request is in, and what
// repositories there are. A repository is a bare one in its folder. Its address is GitHub's own,
// over ssh, and `ssh` (for `GIT_SSH_COMMAND`) leads git from that address to the folder.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
type State = 'OPEN' | 'MERGED' | 'CLOSED';
interface Repo {
  name: string;
  private: boolean;
  pushed_at: string | null;
}

export interface PullRequest {
  url: string;
  number: number;
  state: State;
  headRefName: string;
  title: string;
  body: string;
  base: string;
}

export interface FakeGh {
  command: string;
  /** For git in the tests: GitHub's addresses lead to the bare repositories here. */
  ssh: { GIT_SSH_COMMAND: string; GIT_SSH_VARIANT: string };
  set(url: string, state: State | null): void;
  signOut(): void;
  signIn(): void;
  /** Every call fails as without a network. */
  offline(on: boolean): void;
  heads(byBranch: Record<string, string>): void;
  /** A repository on "GitHub", with what the one at `from` has. Gives its folder. */
  repository(name: string, o?: { from?: string; private?: boolean; pushed_at?: string | null }): string;
  /** So many more that are only in the list. */
  crowd(many: number): void;
  organizations(names: string[]): void;
  /** A clone gets half of the files and then waits (`slow`), or ends with these words (`breaks`); null: as usual. */
  clones(how: 'slow' | { breaks: string } | null): void;
  /** The pull requests there are, as they were opened and changed. */
  opened(): PullRequest[];
  /** One is merged or closed, or its text is changed by a person. */
  change(url: string, more: Partial<PullRequest>): void;
  /** A push over `ssh` ends with these words; null: as usual. */
  pushes(breaks: string | null): void;
  calls(): string[][];
}

/** Writes a `gh` command into `dir`. `set` says what GitHub knows of a pull request (null: nothing); `calls` lists what was asked. */
export function fakeGh(dir: string): FakeGh {
  const command = join(dir, 'gh');
  const states = join(dir, 'gh-states.json');
  const log = join(dir, 'gh-calls.jsonl');
  writeFileSync(command, `#!/bin/sh\nFAKE_GH_DIR='${dir}' exec "${process.execPath}" --disable-warning=ExperimentalWarning "${SELF}" "$@"\n`);
  chmodSync(command, 0o755);
  if (!existsSync(states)) writeFileSync(states, '{}');
  const ssh = join(dir, 'ssh');
  // ssh <host> "git-upload-pack 'someone/alpha.git'"
  writeFileSync(ssh, `#!/bin/sh\ncd '${join(dir, 'repos')}' || exit 1\ncase "$2" in git-receive-pack*) [ -f ../push-breaks ] && { cat ../push-breaks >&2; exit 1; } ;; esac\neval "exec $2"\n`);
  chmodSync(ssh, 0o755);
  mkdirSync(join(dir, 'repos'), { recursive: true });
  const flag = (name: string, on: boolean) => (on ? writeFileSync(join(dir, name), '') : rmSync(join(dir, name), { force: true }));
  return {
    command,
    ssh: { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple' },
    set(url, state) {
      const all = JSON.parse(readFileSync(states, 'utf8')) as Record<string, State>;
      if (state) all[url] = state;
      else delete all[url];
      writeFileSync(states, JSON.stringify(all));
    },
    /** Each branch's newest commit, as a pull request says it. */
    heads: (byBranch) => writeFileSync(join(dir, 'gh-heads.json'), JSON.stringify(byBranch)),
    signOut: () => flag('gh-signed-out', true),
    signIn: () => flag('gh-signed-out', false),
    offline: (on) => flag('gh-offline', on),
    repository(name, o = {}) {
      const at = join(dir, 'repos', `${name}.git`);
      mkdirSync(dirname(at), { recursive: true });
      execFileSync('git', o.from ? ['clone', '-q', '--bare', o.from, at] : ['init', '-q', '--bare', '-b', 'main', at]);
      const all = reposOf(dir).filter((r) => r.name !== name);
      writeFileSync(join(dir, 'gh-repos.json'), JSON.stringify([...all, { name, private: o.private ?? true, pushed_at: o.pushed_at === undefined ? '2026-12-01T00:00:00Z' : o.pushed_at }]));
      return at;
    },
    crowd: (many) =>
      writeFileSync(join(dir, 'gh-repos.json'), JSON.stringify([...reposOf(dir), ...Array.from({ length: many }, (_, i) => ({ name: `team/service-${i}`, private: true, pushed_at: '2026-11-01T00:00:00Z' }))])),
    organizations: (names) => writeFileSync(join(dir, 'gh-orgs.json'), JSON.stringify(names)),
    clones(how) {
      flag('gh-slow', how === 'slow');
      if (how && how !== 'slow') writeFileSync(join(dir, 'gh-breaks'), how.breaks);
      else flag('gh-breaks', false);
    },
    pushes(breaks) {
      if (breaks === null) flag('push-breaks', false);
      else writeFileSync(join(dir, 'push-breaks'), `${breaks}\n`);
    },
    opened: () => jsonOf<PullRequest[]>(join(dir, 'gh-opened.json'), []),
    change(url, more) {
      const all = jsonOf<PullRequest[]>(join(dir, 'gh-opened.json'), []);
      writeFileSync(join(dir, 'gh-opened.json'), JSON.stringify(all.map((p) => (p.url === url ? { ...p, ...more } : p))));
    },
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as string[])
        : [],
  };
}

const jsonOf = <T>(file: string, or: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : or);
const reposOf = (dir: string) => jsonOf<Repo[]>(join(dir, 'gh-repos.json'), []);

/** `gh api <path>`, with the one `--jq` that each of Plan desk's calls has. */
function api(dir: string, args: string[]): number {
  // gh api --method PATCH repos/<name>/pulls/<number> -f body=…
  const patch = args[1] === '--method' && args[2] === 'PATCH' && /^repos\/(.+)\/pulls\/(\d+)$/.exec(args[3]);
  if (patch) {
    const url = `https://github.com/${patch[1]}/pull/${patch[2]}`;
    const gh = fakeGh(dir);
    if (args[4] !== '-f' || !args[5].startsWith('body=') || !gh.opened().some((p) => p.url === url)) throw new Error(`the fake gh cannot change ${url}`);
    gh.change(url, { body: args[5].slice('body='.length) });
    return 0;
  }
  const path = args.find((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '--jq')!;
  const jq = args[args.indexOf('--jq') + 1];
  const lines = (want: string, all: string[]) => {
    if (jq !== want) throw new Error(`the fake gh does not know --jq ${jq}`);
    if (all.length) console.log(all.join('\n'));
    return 0;
  };
  const shown = (r: Repo) => JSON.stringify({ name: r.name, private: r.private, pushed_at: r.pushed_at });
  if (path === 'user') return lines('.login', ['someone']);
  if (path === 'user/orgs?per_page=100') return lines('.[].login', jsonOf<string[]>(join(dir, 'gh-orgs.json'), []));
  if (path === 'user/repos?per_page=100&sort=pushed') {
    const all = reposOf(dir).sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''));
    return lines('.[] | {name: .full_name, private, pushed_at}', (args.includes('--paginate') ? all : all.slice(0, 100)).map(shown));
  }
  const one = /^repos\/(.+)$/.exec(path)?.[1];
  const found = one && reposOf(dir).find((r) => r.name.toLowerCase() === one.toLowerCase());
  if (found) return lines('{name: .full_name, private, pushed_at}', [shown(found)]);
  console.log('{"message":"Not Found"}');
  console.error('gh: Not Found (HTTP 404)');
  return 1;
}

function clone(dir: string, name: string, folder: string): number {
  const found = reposOf(dir).find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!found) {
    console.error(`GraphQL: Could not resolve to a Repository with the name '${name}'. (repository)`);
    return 1;
  }
  const slow = join(dir, 'gh-slow');
  const breaks = join(dir, 'gh-breaks');
  if (existsSync(slow) || existsSync(breaks)) {
    // As git leaves a folder it is not done with: when it is killed, or fails without tidying up.
    mkdirSync(join(folder, '.git'), { recursive: true });
    writeFileSync(join(folder, 'half.txt'), 'half\n');
    while (existsSync(slow)) spawnSync('sleep', ['0.05']);
    if (existsSync(breaks)) {
      console.error(readFileSync(breaks, 'utf8'));
      return 1;
    }
    rmSync(folder, { recursive: true });
  }
  return spawnSync('git', ['clone', '-q', `git@github.com:${found.name}.git`, folder], { stdio: ['ignore', 'inherit', 'inherit'] }).status ?? 1;
}

function main(): number {
  const dir = process.env.FAKE_GH_DIR!;
  const args = process.argv.slice(2);
  appendFileSync(join(dir, 'gh-calls.jsonl'), JSON.stringify(args) + '\n');
  if (args[0] === '--version') {
    console.log('gh version 2.99.0 (fake)');
    return 0;
  }
  const signedOut = existsSync(join(dir, 'gh-signed-out'));
  if (existsSync(join(dir, 'gh-offline'))) {
    console.error('error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com');
    return 1;
  }
  if (signedOut && (args[0] === 'api' || args[0] === 'repo')) {
    console.error('To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.');
    return 4;
  }
  if (args[0] === 'api') return api(dir, args);
  if (args[0] === 'repo' && args[1] === 'clone') return clone(dir, args[2], args[3]);
  if (args.join(' ') === 'config get git_protocol --host github.com') {
    console.log('ssh');
    return 0;
  }
  if (args[0] === 'repo' && args[1] === 'create') {
    const name = args[2];
    if (reposOf(dir).some((r) => r.name.toLowerCase() === name.toLowerCase())) {
      console.error('GraphQL: Name already exists on this account (createRepository)');
      return 1;
    }
    fakeGh(dir).repository(name, { private: args.includes('--private'), pushed_at: null });
    console.log(`https://github.com/${name}`);
    return 0;
  }
  if (args[0] === 'auth' && args[1] === 'status') {
    if (signedOut) {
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
    const wanted = given('--state').toUpperCase();
    console.log(JSON.stringify(all.filter((p) => p.headRefName === given('--head') && (!args.includes('--state') || wanted === 'ALL' || p.state === wanted)).map((p) => ({ ...p, headRefOid: heads[p.headRefName] ?? '' }))));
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
if (process.argv[1] && real(process.argv[1]) === real(SELF)) process.exitCode = main();
