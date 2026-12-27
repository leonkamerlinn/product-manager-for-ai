// What the runner does itself for a build that was handed in, with no agent: `verify` (is what is
// there now checked?) and `deliver` (push it and open the pull request). One thing at a time for a
// task, and never beside an agent in the same copy. Whatever is cut short is done again from its
// start: each step finds what the one before left.
import { isChore } from '../server/domain/handIns.ts';
import type { HandInResult, RunnerItem } from '../server/domain/types.ts';
import { fetchBase, lastMarker, Refused, type WorkToCheck } from './checks.ts';
import { notTaken, ServerError } from './client.ts';
import { expandHome, type RunnerConfig } from './config.ts';
import { ensureGuardHooks, guardEnv } from './guard.ts';
import { afterTests, bringUpToDate, Changed, Conflict, Halfway, hasCommits, Never, openPullRequest, pushWork } from './deliver.ts';
import { safeGitArgs } from './safeGit.ts';
import { baseRef, ensureWorktree, git, originUrl, WorkGone } from './worktree.ts';

export interface ChoresDeps {
  home: string;
  config: () => RunnerConfig;
  gh?: string;
  /** The pauses between tries. After the last one the owner gets the work with the reason. */
  retryMs?: number[];
  now: () => number;
  log: (line: string) => void;
  send(taskId: number, handInId: number, result: HandInResult): Promise<void>;
  /** A note on the task's page. */
  tell(taskId: number, text: string): void;
  /** Says on the task why it waits. */
  waits(item: RunnerItem, reason: string): Promise<void>;
  /** It does not wait any more. */
  goesOn(item: RunnerItem): Promise<void>;
  /** Something ended: the queue is worth a look. */
  changed(): void;
  later(ms: number, fn: () => void): void;
}

export interface Chores {
  /** Starts what waits for the runner, and stops what is out of date. */
  look(o: { items: RunnerItem[]; running: { has(taskId: number): boolean }; held: Record<number, string> }): Promise<void>;
  /** The tasks it is at. */
  busy(): number[];
  stop(): Promise<void>;
}

const RETRY_MS = [60_000, 5 * 60_000];
/** Each may run a project's tests. */
const AT_ONCE = 3;
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const span = (ms: number) => (ms < 90_000 ? 'in a minute' : `in ${Math.round(ms / 60_000)} minutes`);

export function createChores(deps: ChoresDeps): Chores {
  const { home, log, now } = deps;
  const retryMs = deps.retryMs ?? RETRY_MS;
  const going = new Map<number, { key: string; stop: AbortController; done: Promise<void> }>();
  /** By step: how often it failed, and when it is tried again. */
  const failed = new Map<string, { times: number; until: number }>();
  let stopped = false;

  async function place(item: RunnerItem, signal: AbortSignal): Promise<{ work: WorkToCheck & { safe: string[] }; repoPath: string }> {
    const repo = deps.config().repos[item.project];
    if (!repo) throw new Error(`No repository for project "${item.project}" in the runner's config.`);
    const repoPath = expandHome(repo.path);
    const tree = await ensureWorktree({
      home,
      project: item.project,
      repoPath,
      taskId: item.task_id,
      title: item.title,
      recordedBranch: item.hand_in!.branch ?? item.git?.branch ?? null,
      hasWork: true,
      onlyWithWork: true,
    });
    if (tree.setAside) deps.tell(item.task_id, `The folder of ${item.project} is another clone now, and this task's old copy was set aside. Files that were not committed are only there: ${tree.setAside}`);
    const safe = await safeGitArgs(tree.path);
    // The project's tests have an agent's work in them: they push no more than the agent could.
    const env = guardEnv({ hooks: ensureGuardHooks(home), branch: tree.branch, origin: await originUrl(repoPath), runnerPushes: true });
    return { repoPath, work: { home, repo: repoPath, worktree: tree.path, branch: tree.branch, base: await baseRef(repoPath, safe), test: repo.test_command ?? null, safe, env, signal } };
  }

  /** By hand-in: what the runner made of its commit when it brought it up to date, and could not deliver yet. */
  const moved = new Map<number, string>();

  /**
   * The hook of the run checked it, and nothing changed since; or else the runner checks it now.
   * `base`: where the work left the default branch as the remote has it. The change since is what is reviewed.
   */
  async function verify(item: RunnerItem, work: WorkToCheck & { safe: string[] }): Promise<HandInResult> {
    const marker = lastMarker(home, item.task_id);
    const head = await git(work.worktree, ['rev-parse', 'HEAD']);
    const checked = marker && marker.head === head && marker.branch === work.branch ? marker : null;
    if (checked) {
      // The hook found everything committed, and then ran the tests: what is there now came after that.
      if (await afterTests(work, head)) log(`Task #${item.task_id}: what the tests left in its copy was put aside.`);
      const base = await git(work.worktree, [...work.safe, 'merge-base', await fetchBase(work), head]);
      return { result: 'verified', commit: head, base, branch: work.branch, tests: checked.tests };
    }
    const { commit, base, tests } = await bringUpToDate({ ...work, checked: null });
    return { result: 'verified', commit, base, branch: work.branch, tests: tests ?? 'none' };
  }

  async function deliver(item: RunnerItem, { work, repoPath: repo }: Awaited<ReturnType<typeof place>>, signal: AbortSignal): Promise<HandInResult> {
    const h = item.hand_in!;
    const { safe, branch, base } = work;
    const now = await bringUpToDate({ ...work, checked: h.commit_sha, tip: moved.get(h.id) });
    const { commit } = now;
    const rebased = now.rebased || moved.has(h.id);
    if (rebased) moved.set(h.id, commit);
    const delivered = (pr_url: string | null): HandInResult => ({ result: 'delivered', pr_url, commit, rebased, tests: now.tests ?? h.tests ?? 'none' });
    if (!(await hasCommits({ repo, base, commit, safe }))) return delivered(null);
    await pushWork({ repo, branch, commit, base, safe, signal });
    return delivered(await openPullRequest({ gh: deps.gh, repo, branch, base, title: item.title, handIn: h, known: item.git?.pr_url ?? null, folders: [work.worktree, repo], signal }));
  }

  /** How the step ended; null when it is tried again, or was stopped. */
  async function outcomeOf(item: RunnerItem, signal: AbortSignal): Promise<HandInResult | null> {
    try {
      const where = await place(item, signal);
      return await (item.key.startsWith('verify:') ? verify(item, where.work) : deliver(item, where, signal));
    } catch (e) {
      const { message } = e as Error;
      if (signal.aborted) return null;
      // Only what was checked, and reviewed, is delivered: whatever came to the branch since goes that way first.
      if (e instanceof Changed) return { result: 'changed' };
      if (e instanceof Conflict) return { result: 'conflict', reason: message };
      if (e instanceof Refused) return { result: 'refused', reason: message };
      // Who handed it in puts that right. What is on its way to GitHub is the owner's to finish.
      if (e instanceof Halfway) return { result: item.key.startsWith('verify:') ? 'refused' : 'undelivered', reason: message };
      if (e instanceof Never || e instanceof WorkGone) return { result: 'undelivered', reason: message };
      return again(item, message);
    }
  }

  /** It did not work: null when it is tried again after a pause, or else what the owner gets instead. */
  async function again(item: RunnerItem, message: string): Promise<HandInResult | null> {
    const times = (failed.get(item.key)?.times ?? 0) + 1;
    log(`Task #${item.task_id}: step ${item.key} failed (${times}): ${message}`);
    if (times > retryMs.length) return { result: 'undelivered', reason: sentence(message) };
    const pause = retryMs[times - 1];
    failed.set(item.key, { times, until: now() + pause });
    deps.later(pause + 10, deps.changed);
    await deps.waits(item, `${sentence(message)} The runner tries again ${span(pause)}.`);
    return null;
  }

  /** With the commit that the runner itself made of the checked one: it is no change of somebody else's. */
  function withMoved(item: RunnerItem, result: HandInResult): HandInResult {
    const commit = moved.get(item.hand_in!.id);
    return commit && (result.result === 'undelivered' || result.result === 'refused' || result.result === 'conflict') ? { ...result, commit } : result;
  }

  async function doIt(item: RunnerItem, signal: AbortSignal): Promise<void> {
    log(`Task #${item.task_id}: the runner itself does step ${item.key}.`);
    let result = await outcomeOf(item, signal);
    while (result && !signal.aborted) {
      try {
        if (item.runtime?.state === 'waiting') await deps.goesOn(item);
        await deps.send(item.task_id, item.hand_in!.id, withMoved(item, result));
        failed.delete(item.key);
        moved.delete(item.hand_in!.id);
        log(`Task #${item.task_id}: step ${item.key}: ${result.result}.`);
        return;
      } catch (e) {
        const { message } = e as Error;
        // It waits for that no more: the owner wrote meanwhile, or closed it.
        if (e instanceof ServerError && (e.status === 409 || e.status === 404)) return log(`Task #${item.task_id}: step ${item.key} came too late.`);
        if (notTaken(e) && result.result !== 'undelivered') {
          // The same answer would be refused each time.
          result = await again(item, `Plan desk did not take what came of it: ${message}`);
          continue;
        }
        log(`Task #${item.task_id}: Plan desk could not be told how step ${item.key} went: ${message}`);
        failed.set(item.key, { times: failed.get(item.key)?.times ?? 0, until: now() + 10_000 });
        deps.later(10_010, deps.changed);
        return;
      }
    }
  }

  function begin(item: RunnerItem): void {
    const stop = new AbortController();
    const done = doIt(item, stop.signal)
      .catch((e: Error) => log(`Task #${item.task_id}: step ${item.key} broke off: ${e.stack ?? e.message}`))
      .then(() => {
        going.delete(item.task_id);
        if (!stopped) deps.changed();
      });
    going.set(item.task_id, { key: item.key, stop, done });
  }

  return {
    async look({ items, running, held }) {
      const waiting = items.filter((i) => isChore(i.key) && i.hand_in);
      for (const [id, g] of going) if (!waiting.some((i) => i.task_id === id && i.key === g.key)) g.stop.abort();
      for (const key of failed.keys()) if (!waiting.some((i) => i.key === key)) failed.delete(key);
      if (stopped || deps.config().paused) return;
      for (const item of waiting) {
        if (going.has(item.task_id) || running.has(item.task_id) || (failed.get(item.key)?.until ?? 0) > now()) continue;
        if (held[item.task_id]) {
          await deps.waits(item, held[item.task_id]);
          continue;
        }
        if (going.size >= AT_ONCE) break;
        begin(item);
      }
    },
    busy: () => [...going.keys()],
    async stop() {
      stopped = true;
      const all = [...going.values()];
      for (const g of all) g.stop.abort();
      await Promise.all(all.map((g) => g.done));
    },
  };
}
