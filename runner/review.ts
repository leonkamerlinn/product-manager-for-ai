// The review of a finished build: what the reviewer is asked for, what counts as its verdict, and
// the task's copy as it was when the review is over.
import type { HandInResult } from '../server/domain/types.ts';
import { normalizeResult } from '../server/domain/handIns.ts';
import { changedPaths, restoreSnapshot, takeSnapshot } from './chat/snapshot.ts';
import { safeGitArgs } from './safeGit.ts';
import { git } from './worktree.ts';

/** The fixed fields of the answer. The server asks for them in words too (renderReviewPrompt). */
export const VERDICT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'note', 'problems'],
  properties: {
    ok: { type: 'boolean' },
    note: { type: 'string' },
    problems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'line', 'what', 'fix'],
        properties: { file: { type: 'string' }, line: { type: ['integer', 'null'] }, what: { type: 'string' }, fix: { type: 'string' } },
      },
    },
  },
});

type By = Pick<Extract<HandInResult, { result: 'reviewed' }>, 'commit' | 'profile' | 'model' | 'effort'>;

/** The verdict in a run's answer. Throws, in words, when there is none or when it does not fit. */
export function verdictOf(answer: unknown, by: By): HandInResult {
  if (typeof answer !== 'object' || answer === null) throw new Error('The review ended without a verdict.');
  const { ok, note, problems } = answer as Record<string, unknown>;
  try {
    return normalizeResult({ result: 'reviewed', ok, note, problems, ...by });
  } catch (e) {
    throw new Error(`The review gave a verdict that does not fit: ${(e as Error).message}`);
  }
}

/**
 * The task's copy on its branch, at the commit that was handed in, with nothing changed: after a
 * review, and after the project's tests. What was there instead is kept under `ref`. False when it was so already.
 */
export async function putBack(o: { worktree: string; branch: string; commit: string; ref: string }): Promise<boolean> {
  const { worktree: tree, branch, commit, ref } = o;
  // Never a hook of the repository's: changing a ref would start one too. Looked up for each command: some
  // settings are in force only on a certain branch, and the branch changes on the way.
  const run = async (...args: string[]) => git(tree, [...(await safeGitArgs(tree)), ...args]);
  const at = `refs/heads/${branch}`;
  const on = await run('symbolic-ref', '--quiet', 'HEAD').catch(() => null);
  const [head, tip] = [await run('rev-parse', 'HEAD'), await run('rev-parse', at)];
  if (on === at && head === commit && !(await changedPaths(tree)).length) return false;
  await takeSnapshot(tree, ref);
  // The snapshot hangs on what is checked out. The task's branch may have gone another way.
  if (tip !== commit && tip !== head) await run('update-ref', `${ref}-branch`, tip);
  // A rebase that was left open would be gone on with, on another commit.
  await run('rebase', '--quit').catch(() => {});
  await run('symbolic-ref', '-m', 'Plan desk: put back', 'HEAD', at);
  await run('update-ref', '-m', 'Plan desk: put back', at, commit);
  await restoreSnapshot(tree, commit);
  return true;
}
