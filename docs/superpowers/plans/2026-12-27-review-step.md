# The Runner Hands Work In, and the Review Step: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A finished build is checked, pushed and opened as a pull request by the runner, and reviewed by the Senior Orchestrator as a step of its own before the owner is told.

**Architecture:** The server keeps a record of each hand-in. Its field `next` says which step comes next: `verify`, `review`, `fix`, `finish`, `deliver`, or `over`. `stepOf` turns that into the step's key (`review:12`), so the queue, restarts and account changes work as for every step today. The runner does `verify` and `deliver` itself, without an agent, and tells the server the result through one new route.

**Tech Stack:** Node 24, TypeScript run without a build step, `node:sqlite`, Express, React, Electron, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-27-review-step-design.md` (parts 1 and 2; part 3 has its own plan)

## Global Constraints

- The repository is public: no names of the owner, their addresses or projects in code, tests, docs or commits.
- Tests use stand-ins for `claude` and `gh`, temporary repositories and homes. Never the network, `~/.plandesk` or GitHub.
- New tables only; nothing existing changes shape. An older runner with a new server, and the other way round, work as before.
- Agents never merge and never push to the default branch. The runner deletes no branch.
- Plain words, no em dashes in new texts.
- `ok` true needs no problem, `ok` false at least one. At most two send-backs, then `finish`.
- Defaults: review on, reviewer = the runner's default account, `opus`, `high`.

## Review Focus

1. A verdict that arrives after the owner wrote, pressed **Show it to me now**, or after a newer hand-in: refused, and nothing changes.
2. The runner is restarted, or loses its sign-in, between hand-in and delivery: the task waits, and is never shown as reviewed or tested.
3. The task's branch on GitHub has commits that are not on this Mac (the owner changed something there): never overwritten.
4. A project without a test command, and one that delivers by branch: no "tests passed", and no push.
5. The reviewer's run changes files or commits: the work goes on as it was handed in, and what changed is kept aside.

## Files

| File | What it is for |
|---|---|
| `server/domain/handIns.ts` (new) | the record of hand-ins and reviews: create, move on, counts, marks |
| `server/domain/tasks.ts` | calls it: hand-in, step keys, queue items, messages, close, plan, execution |
| `server/domain/render.ts` | the prompts of the new steps and the new hand-in text |
| `server/runnerApi.ts`, `server/api.ts`, `server/mcp.ts` | the runner's route; the owner's two buttons and the review setting; the tool's answer |
| `runner/checks.ts` (new) | the checks before a hand-in, out of `gate.ts`, which keeps only the hook |
| `runner/deliver.ts` (new) | push by commit, bring up to date, pull request |
| `runner/chores.ts` (new) | carries out `verify` and `deliver`: retries, stop, reports |
| `runner/review.ts` (new) | a review run: schema, verdict, putting the copy back |
| `runner/guard.ts`, `runner/runSettings.ts`, `runner/run.ts`, `runner/drivers.ts`, `runner/scheduler.ts`, `runner/loop.ts`, `runner/config.ts`, `runner/settings.ts`, `runner/client.ts` | use the above |
| `web/src/components/HandIns.tsx` (new), `web/src/pages/TaskDetail.tsx`, lists, board | the timeline, the marks, the buttons, the review choice |
| `apps/desktop/src/renderer/Settings.tsx` and the left side | the Senior Orchestrator's settings, the part in a word |

## Shared interfaces

```ts
// server/domain/types.ts
export const NEXT_STEPS = ['verify', 'review', 'fix', 'finish', 'deliver', 'over'] as const;
export type NextStep = (typeof NEXT_STEPS)[number];
export type HandInMark = 'reviewed' | 'not_reviewed' | 'not_independent';
export interface ReviewProblem { file: string; line: number | null; what: string; fix: string }
export interface Review { id: number; hand_in_id: number; reviewer: string; model: string | null; ok: boolean; note: string; problems: ReviewProblem[]; created_at: string }
export interface HandIn {
  id: number; task_id: number; number: number; revision_id: number; next: NextStep;
  by_orchestrator: boolean; builder: string | null; session_id: string | null;
  summary: string; test_steps: TestStepInput[]; branch: string | null; commit_sha: string | null;
  /** null until the runner looked. `none`: the project has no test command. */
  tests: 'passed' | 'none' | null;
  /** Why the runner refused it, or could not bring it up to date. */
  refusal: string | null; mark: HandInMark | null; mark_reason: string | null;
  /** Brought up to date with the default branch after its review; the tests passed again. */
  rebased: boolean;
  /** Why it could not be pushed or opened as a pull request. */
  undelivered: string | null;
  created_at: string; verified_at: string | null; ended_at: string | null; review: Review | null;
}
export interface ReviewSettings { on: boolean; profile: string | null; model: AgentModel | null; effort: EffortLevel | null }
// RunnerInfo gains: can: string[] ('deliver', 'review'), review: ReviewSettings | null
// RunnerItem gains: hands_in: 'runner' | 'agent'; hand_in: HandIn | null; session_id: string | null; undelivered_waits: number[]
// TaskDetail gains: hand_ins: HandIn[]; review: { on: boolean | null; profile: string | null }
// TaskSummary gains: part: 'building' | 'in_review' | 'being_fixed' | 'being_finished' | null

// the runner's answer: POST /runner/tasks/:id/hand-ins/:handIn
export type HandInResult =
  | { result: 'verified'; commit: string; branch: string; tests: 'passed' | 'none' }
  | { result: 'refused'; reason: string }
  | { result: 'conflict'; reason: string }
  | { result: 'reviewed'; commit: string; reviewer: string; model: string | null; ok: boolean; note: string; problems: ReviewProblem[] }
  | { result: 'unreviewed'; reason: string }
  | { result: 'delivered'; pr_url: string; commit: string; rebased: boolean; tests: 'passed' | 'none' }
  | { result: 'undelivered'; reason: string };
```

`next` after each result:

| From | Result | To |
|---|---|---|
| `verify` | verified, review wanted and not by the orchestrator | `review` |
| `verify` | verified, otherwise | `deliver` with pull requests, else to the owner |
| `verify`, `deliver` | refused (third in a row: `finish`) or conflict (second in a row: `finish`) | `fix` |
| `verify`, `deliver` | refused or conflict, handed in by the orchestrator | `finish`; the third in a row goes to the owner with the reason |
| `review` | ok | as "otherwise" above, mark `reviewed` |
| `review` | not ok (second send-back: `finish`) | `fix` |
| `review` | unreviewed | as "otherwise" above, mark `not_reviewed` |
| `deliver` | delivered | to the owner |
| `deliver`, `verify` | undelivered | to the owner, `undelivered` set |

## Tasks

### Task 1: The record of hand-ins on the server

**Files:** create `server/domain/handIns.ts`, `tests/hand-ins.test.ts`; change `server/db.ts`, `types.ts`, `tasks.ts`, `runnerApi.ts`, `mcp.ts`.

**Produces:** the types above; `domain.handInResult(taskId, handInId, runnerId, raw): HandIn`; `domain.deliverAgain(taskId)`; `normalizeHello` keeps `can`.

- [ ] Tests, each failing first:
  - a hand-in from a run of a runner that can `deliver` leaves the task `in_progress` with the key `verify:<id>`; from a session by hand, or a run of a runner that cannot, it goes to `needs_review` as before
  - verified with `deliver: 'branch'` gives the task to the owner with summary, steps and commit; with `pr` the key is `deliver:<id>` and the task stays `in_progress` until `delivered`, and then has `pr_url`
  - auto-done is used only at the end, and never when `undelivered` is set
  - refused gives `fix:<id>`, a new hand-in ends it, the third refusal in a row gives `finish:<id>`
  - a result for a hand-in that is over, or whose step is another one, is refused with 409 and changes nothing
  - a message from the owner in `verify` ends the hand-in: the key is `msg:<n>`, then `build:<rev>`; in `fix` the hand-in stays
  - closing ends it; a new plan ends it; **Run by** "manual" gives it to the owner in `verify` and `deliver`, and in `fix` ends it
  - a queue for a runner that cannot `deliver` has none of the new steps; a session by hand is never given `verify` or `deliver`
  - undelivered: the task is `needs_review` with the reason, `deliverAgain` gives `deliver:<id>` there, also when it is done, and a task that waits for it has it in `undelivered_waits`
- [ ] Build it, all green, commit `feat: a hand-in is a record, and the runner says what became of it`

### Task 2: What agents are told

**Files:** `server/domain/render.ts`, `server/mcp.ts`; tests in `tests/hand-ins.test.ts` and `tests/runner-domain.test.ts`.

- [ ] Tests: with `hands_in: 'runner'` the prompt says to commit and call `submit_for_review`, and names neither `git push` nor `gh pr create`; with `'agent'` it is the old text, word for word; the prompt of `fix` has the reason or the problems and the branch, and says to hand in again; `submit_for_review` answers "Handed in" and tells the agent to end its reply; the brief does not ask for `pr_url` when the runner hands in; `next_step` of a task in `verify` and `deliver` says there is nothing to do
- [ ] Build, green, commit `feat: agents are told to commit and hand in, and nothing about pushing`

### Task 3: The checks as a function of their own

**Files:** create `runner/checks.ts`; change `runner/gate.ts`, `runner/run.ts`; tests `tests/runner-gate.test.ts`, `tests/runner-checks.test.ts` (new).

**Produces:** `checkWork(o: { home; repo; worktree; branch; base; test: string | null; testTimeout?: number; safe?: string[]; signal?: AbortSignal; again: string }): Promise<{ head: string; baseHead: string; tests: 'passed' | 'none' }>`, `class Refused extends Error`; `GateArgs.handsIn: 'runner' | 'agent'`; `lastMarker(home, taskId): Marker | null`.

- [ ] Tests: with `handsIn: 'runner'` an unpushed branch passes and the marker is written, and no refusal names a push; `checkWork` with a `signal` stops the tests and what they started; with `safe` no filter or hook of the repository runs; the marker of the newest run is found
- [ ] Build, green (the old gate tests too), commit `refactor: the checks before a hand-in are a function the runner can call`

### Task 4: The guard refuses pushes and writes to GitHub

**Files:** `runner/guard.ts`, `runner/run.ts`; tests `tests/runner-guard.test.ts`.

**Produces:** `guardEnv({ …, runnerPushes?: boolean })` sets `PLANDESK_RUNNER_PUSHES=1`; `commandVerdict(command, { runnerPushes })`.

- [ ] Tests: with it, a push of the task's own branch to the task's repository is refused and one to a folder on this Mac is not; `gh pr create|edit|close|comment|review|merge|ready`, `gh issue create`, `gh release create`, `gh repo delete`, `gh workflow run`, `gh api -X POST`, `gh api -f a=b` are refused; `gh pr view|list|diff|checks`, `gh run view`, `gh issue list`, `gh api repos/o/r` are not, nor a commit message that contains such words; in a chat nothing changes
- [ ] Build, green, commit `feat: an agent's run neither pushes nor writes to GitHub`

### Task 5: Pushing and the pull request

**Files:** create `runner/deliver.ts`, `tests/runner-deliver.test.ts`; extend `tests/support/fake-gh.ts` (`pr edit`).

**Produces:** `bringUpToDate(o): Promise<{ commit; rebased; tests }>` (throws `Conflict`), `pushWork(o: { repo; branch; commit; safe })` (throws `Refused` for unknown commits on GitHub), `openPullRequest(o: { gh; repo; branch; base; title; handIn; known: string | null }): Promise<string>`, `prText(handIn): string`.

- [ ] Tests: a first push makes the branch on the remote with exactly the commit; a later one adds; after a rebase it is replaced, only when the remote's newest commit was once this branch's own (its reflog); unknown commits there are refused and stay; the default branch is refused; an open pull request of the branch is used and only the part between Plan desk's two marks is changed; a merged or closed one gets a new one; the text has summary, steps and mark, and neither the review's words nor Plan desk's address; the default branch moved without a conflict: rebased, tests run again; with a conflict: the copy is as before, `Conflict` names the files
- [ ] Build, green, commit `feat: the runner pushes the checked commit and opens the pull request`

### Task 6: The runner carries the two steps out

**Files:** create `runner/chores.ts`; change `runner/loop.ts`, `client.ts`, `scheduler.ts`; tests `tests/runner-delivery.test.ts`, `tests/runner-loop.test.ts`.

**Produces:** `createChores({ … }): { look(items): void; busy(taskId): boolean; stop(): Promise<void> }`.

- [ ] Tests, with the whole runner: a build ends in `needs_review` with a pull request, and its commit is on the remote; without the gate's marker the runner runs the tests itself; tests that fail then send the build back with their output, and the next hand-in passes; commits made after the hand-in are checked and delivered too; GitHub away: three tries, then the owner has it with the reason, and **Try again** delivers it; a runner restarted between hand-in and delivery delivers once; a message during the runner's own test run stops that run before the agent starts; a chore takes no place of `max_active_tasks`; the worktree of a done task stays until it is delivered
- [ ] Build, green, commit `feat: the runner checks, pushes and opens the pull request by itself`

### Task 7: The review on the server

**Files:** `server/domain/handIns.ts`, `tasks.ts`, `render.ts`, `api.ts`, `runnerApi.ts`, `db.ts`; tests `tests/review-step.test.ts` (new).

**Produces:** results `reviewed`, `unreviewed`; `PUT /api/tasks/:id/review {on, profile}`; `POST /api/tasks/:id/show-now`; sessions apart for building and finishing.

- [ ] Tests: a verified hand-in of a runner that can `review` gives `review:<id>` with the reviewer's account, model and effort, and no session; ok leads to delivery with the mark `reviewed`; the first send-back gives `fix:<id>` in the builder's account and session, the second `finish:<id>` for the orchestrator; what the orchestrator hands in is not reviewed, is marked `not_independent`, and is not marked done by auto-done; a new accepted plan starts a new count, and one changed in `finish` stays with the orchestrator; `ok` with a problem, or not ok without one, is refused; a verdict on another commit is refused; **Show it to me now** gives the task to the owner at once, marked, also with no runner connected, and the delivery goes on; review off, for the task or in the settings; the reviewer's session is never gone on in; the prompt of a review has the plan, the answers, the owner's messages, the command for the change, the earlier problems, and the summary set apart as a claim
- [ ] Build, green, commit `feat: a finished build is reviewed before the owner hears of it`

### Task 8: The review in the runner

**Files:** create `runner/review.ts`; change `run.ts`, `runSettings.ts`, `drivers.ts`, `scheduler.ts`, `loop.ts`, `config.ts`, `settings.ts`; extend `tests/support/fake-claude.ts` (`review`); tests `tests/runner-review.test.ts` (new), `tests/runner-scheduler.test.ts`.

**Produces:** config `orchestrator: { profile?: string; model: AgentModel; effort: EffortLevel; review: boolean }`; `RunSpec.review?: { schema: string }`; `StreamFacts.structured: unknown`; `putBack(o): Promise<string | null>` (where the changes went).

- [ ] Tests: a build that passes, one sent back once, and one sent back twice and finished, through the whole runner; the reviewer starts without edit tools and without any tool server, and that is not taken for a broken account; changed files and commits are put back and kept under `refs/plandesk/`; no verdict three times: the owner has it, marked, with the reason; at a limit or signed out the other Claude account reviews; a message or **Show it to me now** stops the run; the reason why a review waits is on the task; reviews start before new builds
- [ ] Build, green, commit `feat: the Senior Orchestrator reviews in a run of its own`

### Task 9: An hour without a review

**Files:** `server/push.ts` or beside it, `tasks.ts`; tests `tests/review-step.test.ts`, `tests/push-flow.test.ts`.

- [ ] Tests: a hand-in that has waited an hour for a review that has not started gives one notification with the reason; a running review gives none; it is not said twice, also after a restart
- [ ] Build, green, commit `feat: the owner is told once when a review cannot start`

### Task 10: The task page, the lists, the settings

**Files:** `web/src/components/HandIns.tsx`, `TaskDetail.tsx`, `Status.tsx`, lists and board, `api.ts`; `apps/desktop/src/renderer/Settings.tsx`, the left side; tests in the style of `tests/reopenView.test.ts`, `apps/desktop/tests/`.

- [ ] Tests on the pure part `timelineOf(handIns, runtime): Row[]`: every line of the design's sketch, "no tests to run", "passed, brought up to date since, tests passed again", the reasons, both marks; `part` in the lists
- [ ] Build; look at pictures of the page on a phone and a desktop, light and dark; commit `feat: the task page shows who built, who reviewed and what was sent back`

### Task 11: README, whole check, review

- [ ] The README's parts on handing in, the review and the settings
- [ ] Root suite, desktop unit and real-app tests, typechecks, builds, Linux
- [ ] One real run on a scratch repository with a local remote and a stand-in `gh`: a build that passes, one sent back
- [ ] A fresh review of the whole branch; its important findings fixed, each with a test that failed first
