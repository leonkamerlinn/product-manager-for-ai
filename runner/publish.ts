// A project that is on this Mac only gets a repository on GitHub, always a private one. Each step
// leaves something that can be gone on from: the repository, then the branch in it, then the
// remote here. Only with all three do agents hand in their work there.
import { account, find, owners, REPOSITORY, run } from './github.ts';
import { withRepoLock } from './lock.ts';
import { notePlace, readPlaces } from './places.ts';
import { safeGitArgs } from './safeGit.ts';
import { secretPaths } from './secretFiles.ts';
import { awayReason, git, nameOnGitHub, originUrl, repoIsThere } from './worktree.ts';

interface Project {
  home: string;
  project: string;
  path: string;
  gh?: string;
}

/** What the owner is told before they publish. */
export interface PublishLook {
  /** Who it can belong to, the account first. */
  owners: string[];
  branch: string;
  commits: number;
  /** Files that are not committed: they stay on this Mac. */
  uncommitted: number;
  /** Files in any of the commits, deleted ones too, whose names say that secrets are in them. */
  secrets: string[];
  /** A repository that was made for it when the push failed: the next try pushes to it. */
  created: string | null;
}

const PUSH_MS = 10 * 60_000;

/** The branch to publish and its newest commit; throws with what is in the way. */
async function ready({ project, path }: Project): Promise<{ branch: string; head: string }> {
  if (!repoIsThere(path)) throw new Error(awayReason(project));
  const origin = await originUrl(path);
  if (origin) throw new Error(`${project} has a remote already: ${origin}`);
  const branch = await git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => {
    throw new Error(`${project} is on no branch. Switch to the branch to publish first.`);
  });
  const head = await git(path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(() => {
    throw new Error(`${project} has no commit yet, so there is nothing to publish.`);
  });
  return { branch, head };
}

export async function lookBeforePublish(o: Project): Promise<PublishLook> {
  const { branch } = await ready(o);
  const who = await account(o.gh);
  if (!who.ok) throw new Error(who.said);
  const safe = await safeGitArgs(o.path);
  const [commits, status, files, all] = await Promise.all([
    git(o.path, ['rev-list', '--count', 'HEAD']),
    git(o.path, [...safe, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames']),
    // Every file that any commit brought in: what was deleted since is published with the rest.
    git(o.path, [...safe, '-c', 'log.showRoot=true', 'log', '-m', '--no-renames', '--diff-filter=A', '--name-only', '--format=', '-z', 'HEAD']),
    owners(o.gh),
  ]);
  const named = (text: string) => text.split('\0').map((s) => s.trim()).filter(Boolean);
  return {
    owners: all,
    branch,
    commits: Number(commits),
    uncommitted: named(status).length,
    secrets: secretPaths([...new Set(named(files))].sort()),
    created: readPlaces(o.home)[o.project]?.created ?? null,
  };
}

/** A repository's address, and what git needs to sign in there: with https that is gh's own helper, and no other. */
export function addressOf(name: string, protocol: string, gh: string): { address: string; args: string[] } {
  if (protocol === 'ssh') return { address: `git@github.com:${name}.git`, args: [] };
  const helper = `!'${gh.replace(/'/g, `'\\''`)}' auth git-credential`;
  const key = 'credential.https://github.com.helper';
  return { address: `https://github.com/${name}.git`, args: ['-c', `${key}=`, '-c', `${key}=${helper}`] };
}

/** The new repository, or the one an earlier try made. */
async function repositoryFor(o: Project, wanted: string, gh: string): Promise<string> {
  const { created } = readPlaces(o.home)[o.project] ?? {};
  // It may have been deleted on GitHub since.
  if (created?.toLowerCase() === wanted.toLowerCase() && (await find(created, gh)).length) return created;
  let said: string;
  try {
    said = await run(gh, ['repo', 'create', wanted, '--private'], { timeout: 60_000 });
  } catch (e) {
    const { message } = e as Error;
    if (/name already exists/i.test(message)) throw new Error(`There is a repository ${wanted} on GitHub already. Nothing was changed.`);
    throw new Error(`The repository ${wanted} could not be created: ${message}`);
  }
  const name = nameOnGitHub(said.split('\n').at(-1) ?? '') ?? wanted;
  // Before the push: should that fail, or this end, the next try knows whose it is.
  notePlace(o.home, o.project, { path: o.path, github: null, created: name });
  return name;
}

export async function publish(o: Project & { owner: string }): Promise<{ name: string; url: string }> {
  const { home, project, path } = o;
  const gh = o.gh ?? 'gh';
  const wanted = `${o.owner}/${project}`;
  if (!REPOSITORY.test(wanted)) throw new Error(`"${wanted}" is no repository's name on GitHub.`);
  const { branch, head } = await ready(o);
  const name = await repositoryFor(o, wanted, gh);
  try {
    const protocol = await run(gh, ['config', 'get', 'git_protocol', '--host', 'github.com'], { timeout: 10_000 }).catch(() => 'https');
    const { address, args } = addressOf(name, protocol, gh);
    // An agent can write the repository's settings: no program that is named there runs here.
    await run('git', [...(await safeGitArgs(path)), ...args, 'push', '--quiet', address, `${head}:refs/heads/${branch}`], { cwd: path, timeout: PUSH_MS });
    await withRepoLock(home, path, async () => {
      // What is there now is known: nothing after the push needs the network.
      await git(path, ['update-ref', `refs/remotes/origin/${branch}`, head]);
      await git(path, ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`]);
      await git(path, ['remote', 'add', 'origin', address]);
      await git(path, ['branch', '--quiet', `--set-upstream-to=origin/${branch}`, branch]);
    });
  } catch (e) {
    throw new Error(`The repository ${name} was created, and the push failed: ${(e as Error).message}`);
  }
  notePlace(home, project, { path, github: name });
  return { name, url: `https://github.com/${name}` };
}
