// Git for the owner: what a copy changed, and the two ways its work leaves it. Both are buttons the
// owner presses. No agent can reach them: the runner has no such call.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { gitSnapshot, type GitView } from '../../../../runner/gitView.ts';
import { safeGitArgs } from '../../../../runner/safeGit.ts';
import { baseRef, deliveryOf, nameOnGitHub, originUrl, worktrees } from '../../../../runner/worktree.ts';
import type { Branch, Branches, Delivery, Pair, Place, PullRequest, Where } from '../shared/bridge.ts';
import { isOwn } from '../shared/place.ts';
import { files } from './files.ts';
import type { Folder } from './folders.ts';

export interface OwnersGit {
  where(folder: Folder): Promise<Where>;
  /** Null without git. `placeAt`: what the folder there is called. */
  branches(folder: Folder, placeAt: (path: string) => Place | null): Promise<Branches | null>;
  /** Null for a folder without git, or without a commit. */
  changes(folder: Folder): Promise<GitView | null>;
  /** The project's own folder goes to another branch, with what is not committed. Refuses, in words, and then nothing has changed. */
  switchBranch(folder: Folder, to: { name: string; remote: string | null }): Promise<void>;
  /** A file as it was and as it is; null where it is not there or no text. */
  pair(folder: Folder, path: string): Promise<Pair>;
  delivery(folder: Folder): Promise<Delivery>;
  pullRequestOf(folder: Folder): Promise<PullRequest | null>;
  /** Pushes the chat's branch, and opens a pull request for it unless one is open. */
  openPullRequest(folder: Folder, o: { title: string; body: string }): Promise<PullRequest>;
  /** For a repository without a remote. Changes nothing unless all of it goes through. */
  mergeIntoMain(folder: Folder, title: string): Promise<void>;
}

/** As many letters of a commit's name as are shown. */
const SHORT = 7;

function run(program: string, args: string[], cwd: string, timeout = 60_000): Promise<string> {
  return new Promise((done, fail) => {
    // Nothing that is missing is fetched on the way: that starts a program the repository names.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1', GH_PROMPT_DISABLED: '1', NO_COLOR: '1', LC_ALL: 'C' };
    execFile(program, args, { cwd, timeout, env, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return done(stdout);
      if (error.code === 'ENOENT') return fail(new Error(`${program} is not installed, or not on the PATH this app was built with.`));
      fail(Object.assign(new Error((stderr || stdout).trim().split('\n').slice(-4).join('\n') || error.message), { code: error.code, killed: error.killed, stdout, stderr }));
    });
  });
}

export function ownersGit(o: { gh?: string }): OwnersGit {
  const gh = o.gh ?? 'gh';
  /** What each repository's copies are cut from: it can cost a question to the remote. */
  const bases = new Map<string, Promise<string>>();

  /** The folders that are being switched. */
  const switching = new Set<string>();

  const git = async (cwd: string, ...args: string[]) => run('git', [...(await safeGitArgs(cwd)), ...args], cwd);
  /** For what only reads git's own notes, and has no use for a setting that names a program. */
  const plain = (cwd: string, ...args: string[]) => run('git', args, cwd);
  const isRepo = (path: string) => git(path, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}').then(() => true, () => false);
  const branchOf = async (path: string) => (await git(path, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '')).trim();

  function baseOf(folder: Folder): Promise<string> {
    // The project's own folder shows what is not committed.
    if (folder.place.chat === undefined && folder.place.task === undefined) return Promise.resolve('HEAD');
    let base = bases.get(folder.repo);
    if (!base) {
      base = safeGitArgs(folder.repo).then((safe) => baseRef(folder.repo, safe));
      bases.set(folder.repo, base);
      base.catch(() => bases.delete(folder.repo));
    }
    return base;
  }

  /** The branch of a chat, which is the only one that leaves its copy from here. */
  async function chatBranch(folder: Folder): Promise<{ branch: string; base: string; ahead: number }> {
    const { chat } = folder.place;
    if (chat === undefined) throw new Error('Only a chat’s work leaves from here.');
    const [branch, base] = [await branchOf(folder.path), await baseOf(folder)];
    if (!new RegExp(`^pm/chat-${chat}(?:-|$)`).test(branch)) throw new Error(`The chat’s copy is on ${branch || 'no branch'}. Switch it back to its own branch, pm/chat-${chat}…, in the terminal.`);
    const ahead = Number((await git(folder.path, 'rev-list', '--count', `${base}..HEAD`)).trim());
    return { branch, base, ahead };
  }

  /** `owner/name` on GitHub. */
  async function onGitHub(folder: Folder): Promise<string | null> {
    return nameOnGitHub((await git(folder.repo, 'remote', 'get-url', 'origin').catch(() => '')).trim());
  }

  /** An address is used as it is only when no rule rewrites it and no remote has it for its name. */
  async function sentElsewhere(path: string, address: string): Promise<string | null> {
    const settings = await git(path, 'config', '-z', '--get-regexp', '^(url|remote)\\.').catch((e: { code?: unknown }) => {
      if (e.code === 1) return '';
      throw e;
    });
    for (const setting of settings.split('\0').filter(Boolean)) {
      const cut = setting.indexOf('\n');
      const [name, value] = cut < 0 ? [setting, ''] : [setting.slice(0, cut), setting.slice(cut + 1)];
      if (/^url\..*\.(?:insteadof|pushinsteadof)$/is.test(name) ? address.startsWith(value) : name.startsWith(`remote.${address}.`)) return name;
    }
    return null;
  }

  // gh runs git where it is started: it is started outside the copy, and told what it needs.
  async function pullRequest(repo: string, branch: string): Promise<PullRequest | null> {
    const found = JSON.parse(await run(gh, ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--limit', '10', '--json', 'url,number,state,headRefOid'], homedir())) as (Omit<PullRequest, 'head'> & { headRefOid: string })[];
    const best = found.find((p) => p.state === 'OPEN') ?? found[0];
    return best ? { url: best.url, number: best.number, state: best.state, head: best.headRefOid } : null;
  }

  /** The program of the repository's own that its files go through on their way out, when it is not run from here. */
  async function sealedBy(path: string, safe: string[]): Promise<string | null> {
    for (const arg of safe) {
      const off = /^(filter\.(.+)\.(?:smudge|process))=(?:cat)?$/s.exec(arg);
      if (!off) continue;
      const program = (await plain(path, 'config', '--get', off[1]).catch(() => '')).trim();
      if (program && program !== 'cat') return off[2];
    }
    return null;
  }

  async function switchTo(path: string, { name, remote }: { name: string; remote: string | null }): Promise<void> {
    const ref = remote === null ? `refs/heads/${name}` : `refs/remotes/${remote}/${name}`;
    const known = remote === null || (await plain(path, 'remote')).split('\n').includes(remote);
    if (!name || name.startsWith('-') || !known || !(await plain(path, 'show-ref', '--verify', '--quiet', ref).then(() => true, () => false))) throw new Error(`There is no branch ${name || 'without a name'}${remote === null ? '' : ` on ${remote}`}.`);
    const { branch, head } = await where(path);
    const midway = new Error('Git is in the middle of something in your folder: a merge, a rebase or the like. Finish it or stop it in the terminal first.');
    if (!branch && (await plain(path, 'rev-parse', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply')).split('\n').some((at) => at && existsSync(resolve(path, at)))) throw midway;
    // What "git stash" put away also has the commit before it, until it is dropped.
    if (!branch && head && !(await plain(path, 'for-each-ref', '--count=1', '--contains=HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags')).trim()) throw new Error(`You are on no branch, and no branch has your newest commit, ${head}. Make one for it in the terminal first (git branch a-name), or it is hard to find again.`);
    const safe = await safeGitArgs(path);
    const program = await sealedBy(path, safe);
    if (program) throw new Error(`This repository runs a program of its own on its files (${program}). Plan desk does not run it, and the files would come out unreadable. Switch in the terminal.`);
    if (await onRemoteOnly(path, ref)) throw new Error(`Some files of ${name} are not on this Mac yet: this repository gets them when they are needed, and Plan desk fetches nothing. Switch in the terminal.`);
    const before = await status(path, safe);
    if (remote !== null) await follow(path, safe, name, remote, ref);
    try {
      // Long: a large repository writes many files, and one that is cut off is left half switched.
      // Git writes over what it ignores unless it is told not to, and nothing else has a copy of that.
      await run('git', [...safe, 'switch', '--quiet', '--no-guess', '--no-overwrite-ignore', name], path, 10 * 60_000);
    } catch (e) {
      // It was made for this a moment ago. Git keeps it if it is the one the folder is on.
      if (remote !== null) await run('git', [...safe, 'branch', '--quiet', '-D', name], path).catch(() => {});
      const said = (e as { stderr?: string }).stderr ?? '';
      const files = [...said.matchAll(/^\t(.+)$/gm)].map((m) => m[1]);
      if (files.length && /would (?:be overwritten|be removed|lose)/.test(said)) {
        const top = (await plain(path, 'rev-parse', '--show-toplevel')).trim();
        // A folder counts too when something in it is ignored.
        const kept = (await run('git', [...safe, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', ...files], top).catch(() => '')).split('\0').filter(Boolean);
        const ignored = files.filter((f) => kept.some((k) => k === f || k.startsWith(`${f}/`)));
        if (ignored.length) throw new Error(`${name} has ${ignored.length > 1 ? `its own ${some(ignored)}` : `a ${ignored[0]} of its own`}, and git ignores yours: there is no other copy of ${ignored.length > 1 ? 'them. Move them' : 'it. Move it'} somewhere else first.`);
        const it = files.length > 1 ? 'them' : 'it';
        throw new Error(`${name} has another version of what you changed and did not commit: ${some(files)}. Commit ${it} or put ${it} away first.`);
      }
      const at = /is already (?:used by worktree|checked out) at '(.+)'/.exec(said)?.[1];
      if (at) throw new Error(existsSync(at) ? `${name} is open in another worktree, ${at}.` : `${name} belongs to a worktree whose folder is gone: ${at}. Type git worktree prune in the terminal, and switch again.`);
      if (/cannot switch branch (?:while|in the middle)|resolve your current index/.test(said)) throw midway;
      // Anything else can come after the first files were written.
      const after = await status(path, safe).catch(() => before);
      const other = [...new Set([...after.filter((l) => !before.includes(l)), ...before.filter((l) => !after.includes(l))].map((l) => l.slice(3)))];
      const why = (e as { killed?: boolean }).killed ? 'it took longer than 10 minutes' : (said.trim().split('\n').at(-1) || (e as Error).message).replace(/^\w+: |\.$/g, '');
      if (other.length) throw new Error(`Git stopped on the way to ${name}: ${why}. You are still on ${branch ?? 'no branch'}, but these files are not as they were: ${some(other)}. Look at them under Changes.`);
      throw new Error(`Git did not switch to ${name}: ${why}.`);
    }
  }

  const some = (files: string[]) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;

  const status = async (path: string, safe: string[]) => (await run('git', [...safe, 'status', '--porcelain', '--no-renames', '-z'], path)).split('\0').filter(Boolean);

  /** The branch's files need something that this repository left on the remote. Git finds out halfway. */
  async function onRemoteOnly(path: string, ref: string): Promise<boolean> {
    if (!(await plain(path, 'config', '--get-regexp', '^(remote\\..*\\.(promisor|partialclonefilter)|extensions\\.partialclone)$').catch(() => ''))) return false;
    return plain(path, 'rev-list', '--objects', '--missing=print', '--no-object-names', `${ref}^{tree}`, '^HEAD^{tree}').then((all) => /^\?/m.test(all), () => true);
  }

  /** Makes a branch here that follows one on a remote. Before any file is touched: a name can be impossible here. */
  async function follow(path: string, safe: string[], name: string, remote: string, ref: string): Promise<void> {
    try {
      await run('git', [...safe, 'branch', '--quiet', '--track', name, ref], path);
    } catch (e) {
      const said = (e as { stderr?: string }).stderr ?? '';
      const beside = /'refs\/heads\/([^']+)' exists/.exec(said)?.[1];
      if (beside) throw new Error(`There is a branch ${beside} here already, and git cannot have ${name} beside it. Rename that one in the terminal first (git branch -m ${beside} another-name).`);
      if (/cannot set up tracking/.test(said)) throw new Error(`This repository does not fetch ${name} from ${remote}, so a branch here cannot follow it. Make one in the terminal (git switch --no-track -c ${name} ${remote}/${name}).`);
      throw e;
    }
  }

  async function where(path: string): Promise<Where> {
    // The whole name: the short one is another when a tag is called the same.
    const branch = /^refs\/heads\/(.+)$/m.exec(await plain(path, 'symbolic-ref', '--quiet', 'HEAD').catch(() => ''))?.[1] ?? null;
    if (!branch) return { branch, head: (await plain(path, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(() => '')).slice(0, SHORT) || null, ahead: 0, behind: 0 };
    const track = await plain(path, 'for-each-ref', '--format=%(upstream:track)', `refs/heads/${branch}`).catch(() => '');
    const count = (word: string) => Number(new RegExp(`${word} (\\d+)`).exec(track)?.[1] ?? 0);
    return { branch, head: null, ahead: count('ahead'), behind: count('behind') };
  }

  return {
    where: ({ path }) => where(path),
    async switchBranch({ place, path }, to) {
      if (!isOwn(place)) throw new Error('Only your own folder changes its branch here: somebody works in this one.');
      if (switching.has(path)) throw new Error('Your folder is on its way to another branch already.');
      switching.add(path);
      await switchTo(path, to).finally(() => switching.delete(path));
    },
    async branches({ path }, placeAt) {
      if ((await plain(path, 'rev-parse', '--git-dir').catch(() => null)) === null) return null;
      const [trees, refs, remotes] = await Promise.all([
        worktrees(path),
        plain(path, 'for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(committerdate:iso-strict)%00%(symref)', 'refs/heads', 'refs/remotes'),
        plain(path, 'remote'),
      ]);
      // The longest first: `origin/two` may be the name of a remote beside `origin`.
      const names = remotes.split('\n').filter(Boolean).sort((a, b) => b.length - a.length);
      const all = refs.split('\n').filter(Boolean).flatMap((line): Branch[] => {
        const [ref, at, points] = line.split('\0');
        if (points) return [];
        if (ref.startsWith('refs/heads/')) return [{ name: ref.slice('refs/heads/'.length), remote: null, at }];
        const remote = names.find((n) => ref.startsWith(`refs/remotes/${n}/`));
        return remote ? [{ name: ref.slice(`refs/remotes/${remote}/`.length), remote, at }] : [];
      });
      const here = new Set(all.filter((b) => b.remote === null).map((b) => b.name));
      return {
        trees: trees.filter((t) => !t.bare).map((t) => ({ place: placeAt(t.path), path: t.path, branch: t.branch, head: t.head?.slice(0, SHORT) ?? null })),
        branches: all.filter((b) => b.remote === null || !here.has(b.name)),
      };
    },
    async changes(folder) {
      if (!(await isRepo(folder.path))) return null;
      return gitSnapshot({ worktree: folder.path, branch: (await branchOf(folder.path)) || 'no branch', base: await baseOf(folder), diffs: false });
    },
    async pair(folder, path) {
      const there = files(folder.path);
      there.itself(path);
      const base = (await git(folder.path, 'merge-base', await baseOf(folder), 'HEAD')).trim();
      // The bytes as git keeps them: no filter and no converter runs.
      const before = await git(folder.path, 'cat-file', 'blob', `${base}:${path}`).catch(() => null);
      let after: string | null = null;
      try {
        const now = there.read(path);
        after = 'text' in now ? now.text : null;
      } catch {
        // Deleted.
      }
      return { before: before?.includes('\0') ? null : before, after };
    },
    async delivery(folder) {
      if ((await deliveryOf(folder.repo)) === 'pr') return 'pr';
      return (await originUrl(folder.repo)) === null ? 'merge' : 'none';
    },
    async pullRequestOf(folder) {
      const repo = await onGitHub(folder);
      const branch = await branchOf(folder.path);
      return repo && branch && folder.place.chat !== undefined ? pullRequest(repo, branch) : null;
    },
    async openPullRequest(folder, { title, body }) {
      const { branch, base, ahead } = await chatBranch(folder);
      const repo = await onGitHub(folder);
      if (!repo) throw new Error('The project’s remote is not on GitHub.');
      if (!ahead) throw new Error('There is nothing kept yet. Keep something first.');
      // To the address the pull request is on, not to whatever the copy's settings call "origin".
      const to = (await git(folder.path, 'remote', 'get-url', '--push', '--all', 'origin')).trim();
      if (nameOnGitHub(to)?.toLowerCase() !== repo.toLowerCase()) throw new Error(`The project is ${repo} on GitHub, and its remote pushes to ${to.replace(/\s+/g, ', ')}. Push the branch in the terminal.`);
      const rule = await sentElsewhere(folder.path, to);
      if (rule) throw new Error(`The repository's git settings send ${to} to another address (${rule}). Remove the setting, or push the branch in the terminal.`);
      await git(folder.path, 'push', '--quiet', '--no-signed', '--receive-pack=git-receive-pack', to, `refs/heads/${branch}:refs/heads/${branch}`);
      const open = await pullRequest(repo, branch);
      const head = (await git(folder.path, 'rev-parse', 'HEAD')).trim();
      if (open?.state === 'OPEN') return { ...open, head };
      const said = await run(gh, ['pr', 'create', '--repo', repo, '--head', branch, '--base', base.replace(/^origin\//, ''), '--title', title, '--body', body], homedir());
      const url = /https:\/\/\S+\/pull\/(\d+)/.exec(said);
      if (!url) throw new Error(`GitHub did not say where the pull request is: ${said.trim()}`);
      return { url: url[0], number: Number(url[1]), state: 'OPEN', head };
    },
    async mergeIntoMain(folder, title) {
      const { branch, base, ahead } = await chatBranch(folder);
      const { repo } = folder;
      if ((await originUrl(repo)) !== null) throw new Error('The project has a remote: open a pull request instead.');
      if (!ahead) {
        const kept = (await git(repo, 'rev-list', '--count', '--merges', `--grep=^Merge `, base)).trim() !== '0';
        throw new Error(kept ? `Everything kept is in ${base} already.` : 'There is nothing kept yet. Keep something first.');
      }
      const on = await branchOf(repo);
      if (on !== base) throw new Error(`The project’s folder is on ${on || 'no branch'}, not on ${base}. Switch it to ${base} first.`);
      if ((await git(repo, 'status', '--porcelain', '--untracked-files=no')).trim()) throw new Error('The project’s folder has changes that are not committed. Commit them or put them away first.');
      // Tried without touching anything first.
      const conflicts = await git(repo, 'merge-tree', '--write-tree', '--name-only', '--no-messages', base, branch).then(
        () => [],
        (e: { code?: unknown; stdout?: string; message: string }) => {
          if (e.code !== 1) throw e;
          return (e.stdout ?? '').split('\n').slice(1).filter(Boolean);
        },
      );
      if (conflicts.length) throw new Error(`${base} changed the same lines: ${conflicts.slice(0, 5).join(', ')}${conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''}. Ask the agent to bring its branch up to date with ${base}, keep that, and merge again.`);
      try {
        await git(repo, 'merge', '--no-ff', '--quiet', '-m', `Merge ${title.replace(/\s+/g, ' ').trim()}`, `refs/heads/${branch}`);
      } catch (e) {
        await git(repo, 'merge', '--abort').catch(() => {});
        throw e;
      }
    },
  };
}
