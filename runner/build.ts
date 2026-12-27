// A build by an agent that has no tool of Plan desk: Antigravity. It can change files in the task's
// copy, and nothing else. So the runner does what is around that: it sets the copy up, starts the
// work in Plan desk, gives the agent what it needs, commits what it leaves, and hands it in.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { RunnerItem, TestStepInput } from '../server/domain/types.ts';
import { TASK_FOLDER } from '../server/domain/render.ts';
import { CLOSED, closedPaths, NotForAntigravity, OF_ANTIGRAVITY } from './antigravity.ts';
import { ServerError, type Built } from './client.ts';
import { expandHome } from './config.ts';
import { apart, Halfway, hasCommits, nowhere, takeBack } from './deliver.ts';
import { ensureGuardHooks, guardEnv } from './guard.ts';
import { keep, putBack } from './keep.ts';
import { hasWork, logPathFor, noRun, processFailure, untilOver, type RunDeps, type RunOutcome, type StepRun } from './run.ts';
import { safeGitArgs } from './safeGit.ts';
import { setUp } from './setup.ts';
import { baseRef, ensureWorktree, git, originUrl, setupNote, wholeRef, WorkGone } from './worktree.ts';

export interface BuildDeps extends RunDeps {
  /** Plan desk is told that the work begins, and says what the agent is told. */
  begin(o: { branch: string; worktree_path: string }): Promise<{ prompt: string; pictures: string[] }>;
  picture(name: string): Promise<Buffer>;
  /** The run is not wanted any more: also while there is no agent yet. */
  signal: AbortSignal;
}

const SETUP_MS = 15 * 60_000;
/** What says which packages a project has: when one of them changes, the copy is set up again. */
const LOCK_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|composer\.lock|go\.sum|mix\.lock|Podfile\.lock|Package\.resolved|gradle\.lockfile)$/;

/** What the copy is set up for: the command, and the lock files as they are committed. */
async function setupFor(command: string, tree: string, safe: string[]): Promise<string> {
  const files = (await git(tree, [...safe, 'ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter((line) => LOCK_FILE.test(line.slice(line.indexOf('\t') + 1)));
  return createHash('sha256').update([command, ...files].join('\0')).digest('hex');
}

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** Runs the project's setup command, unless the copy is set up already. Null, or what it said last. */
async function setUpOnce(command: string, tree: { path: string; created: boolean }, safe: string[], o: { signal: AbortSignal; env: Record<string, string> }): Promise<string | null> {
  const note = setupNote(tree.path);
  if (!tree.created && read(note) === (await setupFor(command, tree.path, safe))) return null;
  const failure = await setUp(command, tree.path, { limitMs: SETUP_MS, ...o });
  if (failure === null) writeFileSync(note, await setupFor(command, tree.path, safe));
  return failure;
}

/**
 * What is in the folders that Antigravity starts programs from, and is not from the default branch:
 * by path. `base`: the default branch. Also what git does not look at.
 */
export async function foreign(copy: string, base: string, safe: string[]): Promise<string[]> {
  closedPaths(copy);
  const at = OF_ANTIGRAVITY.map((name) => `:(top,icase)${name}`);
  const from = await git(copy, [...safe, 'merge-base', 'HEAD', wholeRef(base)]);
  const [changed, untracked] = await Promise.all([
    git(copy, [...safe, 'diff', '--no-ext-diff', '--name-only', '-z', from, '--', ...at]),
    git(copy, [...safe, 'ls-files', '-z', '--others', '--', ...at]),
  ]);
  return [...new Set(`${changed}\0${untracked}`.split('\0').filter(Boolean))].sort();
}

interface Answer {
  outcome: 'done' | 'stuck';
  summary: string;
  steps: TestStepInput[];
  why: string;
}

/** The fixed fields; null when the answer does not have them. */
function answerOf(raw: unknown): Answer | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { outcome, summary, test_steps, why } = raw as Record<string, unknown>;
  if (outcome !== 'done' && outcome !== 'stuck') return null;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const steps = (Array.isArray(test_steps) ? test_steps : []).map((s) => ({ action: text(s?.action), expected: text(s?.expected) })).filter((s) => s.action);
  return { outcome, summary: text(summary), steps, why: text(why) };
}

const some = (files: string[]) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`;

/** Repositories inside the copy. Git takes nothing of what is in them. */
async function inner(tree: string, safe: string[]): Promise<string[]> {
  return (await git(tree, [...safe, 'ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter((path) => path.endsWith('/'));
}

/** The summary as the text of a commit: its first line first, and nothing in it that GitHub would act on. */
function commitText(summary: string, folders: string[]): string {
  const text = nowhere(apart(summary), folders);
  const [first, ...rest] = text.split('\n');
  if (first.length > 100) return `${first.slice(0, 97).replace(/\s+\S*$/, '')}…\n\n${text}`;
  return [first, rest.join('\n').trim()].filter(Boolean).join('\n\n');
}

/** Commits what was left in the copy. Gives the branch's newest commit. */
export async function commitAll(tree: string, message: string, safe: string[]): Promise<string> {
  // `git add` would look into the repositories that are on record in this one, with their own settings (safeGit.ts).
  const inside = (await git(tree, [...safe, 'ls-files', '-z', '--stage'])).split('\0').filter((line) => line.startsWith('160000 ')).map((line) => line.slice(line.indexOf('\t') + 1));
  await git(tree, [...safe, 'add', '--all', '--', ':/', ...inside.map((path) => `:(top,exclude,literal)${path}`)]);
  if (await git(tree, [...safe, 'diff', '--cached', '--name-only'])) await git(tree, [...safe, 'commit', '--quiet', '--no-verify', '-m', message]);
  return git(tree, ['rev-parse', 'HEAD']);
}

interface Copy {
  path: string;
  branch: string;
  repo: string;
  /** The default branch. */
  base: string;
  /** Why Antigravity cannot work in it. */
  not: string | null;
}

/** The task's copy, set up for an agent that can install nothing. A string: why not now. */
async function ready(deps: BuildDeps, item: RunnerItem): Promise<Copy | { fresh: string } | string> {
  const repo = deps.config.repos[item.project];
  if (!repo) return `No repository for project "${item.project}" in the runner's config.`;
  const repoPath = expandHome(repo.path);
  const tree = await ensureWorktree({
    home: deps.home,
    project: item.project,
    repoPath,
    taskId: item.task_id,
    title: item.title,
    recordedBranch: item.git?.branch ?? null,
    hasWork: hasWork(item),
  });
  if (tree.setAside) return { fresh: tree.setAside };
  const safe = await safeGitArgs(tree.path);
  const copy: Copy = { path: tree.path, branch: tree.branch, repo: repoPath, base: await baseRef(repoPath, safe), not: null };
  try {
    await takeBack(tree.path, safe);
  } catch (e) {
    // An agent before it was cut in the middle of a rebase, or the owner is at one.
    if (e instanceof Halfway) return { ...copy, not: `${e.message} Antigravity cannot do either.` };
    throw e;
  }
  const on = await git(tree.path, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null);
  if (on !== tree.branch) return { ...copy, not: `The task's copy is on ${on === null ? 'no branch' : `the branch ${on}`}, and the task's branch is ${tree.branch}. Antigravity cannot change that.` };
  try {
    const files = await foreign(tree.path, copy.base, safe);
    if (files.length) return { ...copy, not: `This task's copy has changes in folders from which Antigravity starts programs, outside of its sandbox: ${some(files)}. So it does not build there.` };
  } catch (e) {
    if (e instanceof NotForAntigravity) return { ...copy, not: e.message };
    throw e;
  }
  if (repo.setup_command) {
    const env = guardEnv({ hooks: ensureGuardHooks(deps.home), branch: tree.branch, origin: await originUrl(repoPath), runnerPushes: true });
    const said = await setUpOnce(repo.setup_command, tree, safe, { signal: deps.signal, env });
    if (said !== null) return `The setup command of ${item.project} failed (${repo.setup_command}). It said last: ${said.split('\n').slice(-6).join('\n').slice(-800)}`;
  }
  return copy;
}

/** What the agent gets from the runner, in the copy, out of git's sight. */
async function layOut(folder: string, o: { test: string | undefined; pictures: string[]; picture: (name: string) => Promise<Buffer> }): Promise<void> {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  writeFileSync(join(folder, '.gitignore'), '*\n');
  if (o.test) writeFileSync(join(folder, 'tests.txt'), `${o.test}\n`);
  for (const name of o.pictures.filter((n) => /^\w[\w.-]*$/.test(n))) {
    mkdirSync(join(folder, 'pictures'), { recursive: true });
    try {
      writeFileSync(join(folder, 'pictures', name), await o.picture(name));
    } catch (e) {
      // Gone from Plan desk: the work does not wait for it.
      if (!(e instanceof ServerError && e.status === 404)) throw e;
    }
  }
}

/** What came of a run that ended by itself. `touched`: what it changed and must not. Throws, in words, when it is as good as none. */
async function cameOf(raw: unknown, item: RunnerItem, copy: Copy, touched: string[]): Promise<Built> {
  const answer = answerOf(raw);
  if (!answer) throw new Error('Antigravity ended without the answer that was asked for.');
  if (answer.outcome === 'stuck') return { result: 'stuck', reason: answer.why || answer.summary || 'It did not say why.' };
  if (touched.length) return { result: 'stuck', reason: `Antigravity changed files from which agents start programs, outside of its sandbox: ${some(touched)}. They were put back as they were.` };
  const safe = await safeGitArgs(copy.path);
  const repositories = await inner(copy.path, safe);
  if (repositories.length) return { result: 'stuck', reason: `Antigravity left a repository of its own in the project: ${some(repositories)}. What is in it would not come along.` };
  const summary = answer.summary || item.title;
  const head = await commitAll(copy.path, commitText(summary, [copy.path, copy.repo]), safe);
  // What came back may be no problem: then nothing changes, and the summary says why, for the next review.
  if (!item.key.startsWith('fix:') && !(await hasCommits({ ...copy, commit: head, safe }))) throw new Error('Antigravity said that it was done, and changed nothing.');
  return { result: 'done', summary, test_steps: answer.steps, branch: copy.branch, commit: head };
}

export async function runBuild(deps: BuildDeps, run: StepRun): Promise<RunOutcome> {
  const { item } = run;
  const logPath = logPathFor(deps.home, item.task_id, item.key, (deps.now ?? Date.now)());
  const none: RunOutcome = { ...noRun(run.sessionId), logPath };

  let copy: Copy;
  try {
    const got = await ready(deps, item);
    if (deps.signal.aborted) return none;
    if (typeof got === 'string') return { ...none, failure: got };
    if ('fresh' in got) return { ...none, fresh: got.fresh };
    copy = got;
  } catch (e) {
    if (e instanceof WorkGone) return { ...none, workGone: e.setAside };
    return { ...none, failure: `The task's worktree could not be made: ${(e as Error).message}` };
  }

  const folder = join(copy.path, TASK_FOLDER);
  let prompt: string;
  let gitFolder: string;
  try {
    let told: Awaited<ReturnType<BuildDeps['begin']>>;
    try {
      told = await deps.begin({ branch: copy.branch, worktree_path: copy.path });
    } catch (e) {
      // It waits for something else by now: the owner wrote, or closed it.
      if (e instanceof ServerError && (e.status === 409 || e.status === 404)) return { ...none, late: true };
      throw e;
    }
    if (copy.not) return { ...none, built: { result: 'stuck', reason: copy.not } };
    prompt = told.prompt;
    gitFolder = await git(copy.path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    keep(copy.path, CLOSED);
    await layOut(folder, { test: deps.config.repos[item.project].test_command, pictures: told.pictures, picture: deps.picture });
  } catch (e) {
    rmSync(folder, { recursive: true, force: true });
    return { ...none, failure: `The build could not be begun: ${(e as Error).message}` };
  }

  const watch = deps.watch?.({ runId: basename(logPath, '.jsonl') });
  watch?.started({ worktree: copy.path, branch: copy.branch, base: copy.base });
  const { end, tooLong } = await untilOver(
    deps,
    deps.driver.start({
      prompt,
      sessionId: run.sessionId,
      resume: run.resume,
      model: item.execution.model,
      effort: null,
      cwd: copy.path,
      settings: null,
      logPath,
      readable: [gitFolder],
      onEvent: watch ? (e) => watch.event(e) : undefined,
    }),
  );
  const done: RunOutcome = {
    ...none,
    exitCode: end.exitCode,
    facts: end.facts,
    timedOut: tooLong !== null,
    started: true,
    sessionId: end.facts.session ?? run.sessionId,
    failure: tooLong ?? processFailure('Antigravity', end),
    worktree: copy.path,
    branch: copy.branch,
  };
  try {
    rmSync(folder, { recursive: true, force: true });
    // Before any git, which the file .git leads, and before Claude comes here.
    const touched = putBack(copy.path);
    if (touched.some((path) => path === '.git' || path.startsWith('.git/'))) throw new Error("Antigravity changed the copy's own .git file, which says where the repository is. It was put back.");
    if (!done.failure) done.built = await cameOf(end.facts.structured, item, copy, touched);
  } catch (e) {
    done.failure = (e as Error).message;
  }
  try {
    await watch?.ended(done);
  } catch {
    // the feed is a convenience: the run's outcome stands
  }
  return done;
}
