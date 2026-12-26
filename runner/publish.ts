// A project that is on this Mac only gets a repository on GitHub, always a private one. Each step
// leaves something that can be gone on from: the repository, then the branch in it, then the
// remote here. Only with all three do agents hand in their work there.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { account, find, owners, REPOSITORY, run } from './github.ts';
import { withRepoLock } from './lock.ts';
import { notePlace, readPlaces } from './places.ts';
import { safeGitArgs } from './safeGit.ts';
import { secretPaths } from './secretFiles.ts';
import { awayReason, baseRef, git, nameOnGitHub, originUrl, repoIsThere } from './worktree.ts';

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
  /** The branch's newest commit. What is published is this, or nothing. */
  head: string;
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
  // Agents take the branch that is published first for the one to build on, and so does GitHub.
  const base = await baseRef(path);
  if (branch !== base) throw new Error(`${project} is on the branch ${branch}, and agents build on ${base}. Switch to ${base} to publish it.`);
  return { branch, head };
}

/**
 * An empty repository that only borrows the project's commits, and what goes between `git` and its
 * command there. What is published is looked at and pushed from here, so both see the same. An agent
 * can write the project's own git settings and records: there they could name a program that
 * connects or another address to push to, or hide a part of the history. Here only the owner's own
 * settings (global and system) are in force.
 */
async function borrowed<T>(path: string, use: (cwd: string, safe: string[]) => Promise<T>): Promise<T> {
  const objects = resolve(path, await git(path, ['rev-parse', '--git-path', 'objects']));
  const format = await git(path, ['rev-parse', '--show-object-format']);
  const cwd = mkdtempSync(join(tmpdir(), 'plandesk-publish-'));
  try {
    await git(cwd, ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, '.']);
    // As JSON: git reads a line that begins with a quote that way, whatever is in the path.
    writeFileSync(join(cwd, 'objects', 'info', 'alternates'), `${JSON.stringify(objects)}\n`);
    // The summary of the history that git keeps beside the commits is a file like any other.
    return await use(cwd, [...(await safeGitArgs(cwd)), '-c', 'core.commitGraph=false']);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** How many commits there are, and every file that any of them brought in: what was deleted since is published with the rest. */
async function history({ project, path }: Project, head: string): Promise<{ commits: number; files: string }> {
  try {
    return await borrowed(path, async (cwd, safe) => ({
      commits: Number(await git(cwd, [...safe, 'rev-list', '--count', head])),
      files: await git(cwd, [...safe, '-c', 'log.showRoot=true', 'log', '--diff-merges=separate', '--no-renames', '--diff-filter=A', '--name-only', '--format=', '-z', head]),
    }));
  } catch (e) {
    if ((await git(path, ['rev-parse', '--is-shallow-repository'])) !== 'true') throw e;
    throw new Error(`${project} has only the newest part of its history on this Mac, and GitHub takes a new repository only with all of it.`);
  }
}

export async function lookBeforePublish(o: Project): Promise<PublishLook> {
  const { branch, head } = await ready(o);
  const who = await account(o.gh);
  if (!who.ok) throw new Error(who.said);
  const safe = await safeGitArgs(o.path);
  const [{ commits, files }, status, all] = await Promise.all([
    history(o, head),
    git(o.path, [...safe, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames']),
    owners(o.gh),
  ]);
  const named = (text: string) => text.split('\0').map((s) => s.trim()).filter(Boolean);
  return {
    owners: all,
    branch,
    head,
    commits,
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
  // It may have been deleted on GitHub since, or shown to everyone.
  const [there] = created?.toLowerCase() === wanted.toLowerCase() ? await find(created, gh) : [];
  if (there && !there.private) throw new Error(`The repository ${there.name} is public on GitHub now, so nothing was pushed to it. Make it private there first, or delete it.`);
  if (there) return there.name;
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

/** `branch` and `head`: what the owner was shown by `lookBeforePublish`. */
export async function publish(o: Project & { owner: string; branch: string; head: string }): Promise<{ name: string; url: string }> {
  const { home, project, path } = o;
  const gh = o.gh ?? 'gh';
  const wanted = `${o.owner}/${project}`;
  if (!REPOSITORY.test(wanted)) throw new Error(`"${wanted}" is no repository's name on GitHub.`);
  const { branch, head } = await ready(o);
  if (branch !== o.branch || head !== o.head) throw new Error(`${project} has changed since you looked. Look again before you publish it.`);
  const name = await repositoryFor(o, wanted, gh);
  try {
    const protocol = await run(gh, ['config', 'get', 'git_protocol', '--host', 'github.com'], { timeout: 10_000 }).catch(() => 'https');
    const { address, args } = addressOf(name, protocol, gh);
    await borrowed(path, (cwd, safe) => run('git', [...safe, ...args, 'push', '--quiet', address, `${head}:refs/heads/${branch}`], { cwd, timeout: PUSH_MS }));
    const safe = await safeGitArgs(path);
    await withRepoLock(home, path, async () => {
      // What is there now is known: nothing after the push needs the network.
      await git(path, [...safe, 'update-ref', `refs/remotes/origin/${branch}`, head]);
      await git(path, [...safe, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`]);
      await git(path, [...safe, 'remote', 'add', 'origin', address]);
      await git(path, [...safe, 'branch', '--quiet', `--set-upstream-to=origin/${branch}`, branch]);
    });
  } catch (e) {
    throw new Error(`The repository ${name} was created, and the push failed: ${(e as Error).message}`);
  }
  notePlace(home, project, { path, github: name });
  return { name, url: `https://github.com/${name}` };
}
