# Plan desk runner: unattended work on a Mac (design)

Phase 1 of `2026-12-11-apple-ecosystem-brief.md`. **This document is the whole Phase 1 specification.** Where it is silent, the brief does not apply.

## Why

Today Claude works on Plan desk tasks only while a `/pm:work` loop is open in a terminal, and that loop stops after about 25 minutes with nothing to do. The owner wants a Mac mini that picks up work by itself whenever they act, often from the phone: a queued draft gets planned, an accepted plan gets built, feedback gets read. It must survive sleep, reboots, network drops and one Claude account hitting its usage limit.

The two promises stay server-enforced: nothing is built before a plan is accepted, and the owner sees the exact text an agent receives.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| A. Everything in Swift (the brief): a menu bar app that is also the daemon | One process to install. But the logic is tested only on a Mac, shares no types with the server, and cannot be reused by a Linux worker later | Rejected |
| **B. A TypeScript runner in this repo, plus a thin SwiftUI menu bar app** | Two pieces. The runner is tested by the existing CI, imports `server/domain/types.ts`, and runs with no build step. The Swift app only shows status and edits one config file | **Chosen by the owner** |
| C. TypeScript only, no app | Least work. But nothing on screen says whether the runner is up, paused or signed out, and "Sign in again" has nowhere to appear | Rejected |

**Decided with the owner:**

- Finished work is delivered as a **pull request that the owner merges**. The runner and its agents never merge. A task that waits for another starts building only once the other's pull request is merged.
- The runner never deletes a branch.

## What changes from the brief, and why

| Brief | This design | Reason (verified 11 Dec 2026) |
|---|---|---|
| Daemon written in Swift | Runner in TypeScript (`runner/`), Swift only for the menu bar app | See Approaches |
| Runner signs in with OAuth and reads `/api/events` | A `/runner` route group behind an OAuth token with a `runner` scope | An OAuth token opens only `/mcp` today; everything else needs the owner cookie. Owner rights on a Mac where agents have a shell would let an agent accept its own plan |
| Catch-up sync from `GET /api/projects` | `GET /runner/queue` | `/api/projects` returns counts. The work list is `domain.actionable()`, reachable only over MCP today |
| Problems via `POST /api/problems/report` | `POST /runner/problems`, source `runner` | The existing route is owner-only and hard-codes `source: 'browser'` |
| Auto-offload with `claude --cloud` | Not in Phase 1 | `claude --cloud "<description>"` is rejected in non-interactive runs. The only documented headless start needs a self-hosted environment pool. It gets its own spike and design later |
| Four new tables | Three for the runner (`task_execution_config`, `task_runtime`, `runners`) plus one small sign-in table | The schema has no migrations, so a table's shape is permanent. `task_locality` only feeds cloud routing and `task_variants` only feeds bake-offs: both wait for their designs |
| `mode`, `orchestrator_profile`, profiles `agy`/`codex`/`multi` | Phase 2 | Same reason. Profiles in Phase 1: `claude`, `claude2`, and `manual` (the owner runs it by hand) |
| Native `IOPMAssertion` in Swift | The runner starts `/usr/bin/caffeinate -ims -w <its pid>` | The process that must stay awake is the runner, and it must hold the assertion even when the menu bar app is closed |
| Rebase and test before `submit_for_review`, done by the runner | A `PreToolUse` hook the runner attaches to every run. It checks; the agent does the rebase | The agent, not the runner, calls `submit_for_review`. A hook is the only way to block that call, and a hook that rewrites the branch under a working agent would surprise it |
| `packages/swift-core` | Phase 3 | Nothing in Phase 1 needs it once the runner is TypeScript |

## What the spikes showed

Run on 11 Dec 2026 with Claude Code 2.1.341, in a scratch folder, against a throwaway local Plan desk, a scratch repository with a local bare remote, and a fake `gh`. Nothing was kept.

| Question | Result |
|---|---|
| Does `claude -p --session-id <uuid>` plan a task through the MCP tools with `--permission-mode auto --permission-prompts none --allowedTools mcp__pm`? | **Yes.** `claim_task` and `submit_plan` were called; exit 0 |
| Does `--resume <uuid>` work from another folder (the task's worktree)? | **Yes.** The transcript stays under the folder of the first run |
| Does a `--settings` hook on an MCP tool run in `-p` mode, and does exit 2 block the call? | **Yes.** The agent got the hook's stderr as the tool's error, rebased, pushed again with a lease, called `submit_for_review` again and passed |
| Does a hook that times out block? | **Only with `"onFailure": "block"`.** Without it the call goes through |
| Does `auto` let the agent edit, test, commit, push its branch, force-push with a lease and run `gh pr create`? | **Yes**, against the local remote and the fake `gh`. A push to GitHub itself is first proven by the dogfood pull request |
| Does the hosted Plan desk connect in a headless run? | **Yes.** With the profile's own configuration, 11 MCP servers and 355 tools load. With `--strict-mcp-config --mcp-config` naming the same URL under the same name, only Plan desk loads (42 tools) and the stored sign-in is still used |
| What does a run on a signed-out profile look like? | Exit 1; an `assistant` event with `error: "authentication_failed"`; a `result` with `is_error: true` but `subtype: "success"` |
| What does `--resume` of an unknown session look like? | A lone `result` with `subtype: "error_during_execution"` and no `system/init` event |
| Does `--resume` under the **other** profile work, and can that profile then call a Plan desk tool? | **Not run yet.** The default profile's login on this Mac had expired, and signing in needs the owner. Checked without a run: both profiles share one session store (the second profile's `projects` folder is a link to the first's) and both have the server under the name `pm` with the same URL |

What the design takes from them:

- The `stream-json` output needs `--verbose`. Hook events come **before** `system/init`, so the runner finds that event by its type, never by its position.
- A run's failure is read from `result.is_error`, `result.terminal_reason` and an `assistant` event's `error`, never from `subtype`.
- A run that ends without a `system/init` after `--resume` means the session is gone: the next attempt starts a new session. This is also the fallback if resuming under the other profile turns out not to work. `get_task` gives a new session the whole history.
- For the default profile `CLAUDE_CONFIG_DIR` must be **unset**: pointing it at `~/.claude` makes the CLI look for a different configuration file. A driver's `config_dir` is therefore optional.
- The CLI waits 3 seconds for standard input when it is a pipe: the runner starts it with standard input closed.
- `git worktree add -b <branch> <path> origin/main` makes `origin/main` the branch's upstream, so a plain `git push` would aim at main. The runner creates the branch with `--no-track`.
- A blocked call appears in the result's `permission_denials`, so that list is not read as "the classifier refused something".
- A driver option `strict_mcp` (default off) starts the CLI with only Plan desk's MCP server. Off keeps what the owner's own sessions have; on is leaner and worth trying once the runner is in daily use.

## How it works, end to end

1. The owner installs the runner once on the Mac: `npm run runner -- login` (browser consent with the owner password), `add <repo path>` per repository, `install` (launchd).
2. launchd keeps `node runner/index.ts run` alive. The runner holds the Mac awake, says hello to Plan desk every 30 seconds, and keeps one event stream open.
3. On every event, on every reconnect, and every 60 seconds, the runner reads `GET /runner/queue`: the tasks that need an agent, in Plan desk's own order, each with its settings and the prompt to use.
4. For each item, up to `max_active_tasks` (default 2), the runner makes sure the task has a git worktree, then starts the chosen CLI in it with the server's prompt. One run handles one step of one task.
5. The agent works through the existing MCP tools. Every existing guard applies unchanged.
6. To hand in a build, the agent pushes its branch, opens a pull request and calls `submit_for_review` with its URL. A hook lets that call through only when the branch is up to date with the default branch, the tests pass, and the pushed branch is what was tested.
7. When the run ends, the runner reads the queue again. If the same step is still open, that was a failed attempt: it retries, on the other profile when the first is rate-limited, and gives up after three attempts with a Problem the owner can see and a **Try again** button on the task.
8. The owner reviews in Plan desk, merges the pull request on GitHub, and marks the task done.
9. The task page shows who runs the task, a **Running on <host>** tag, the pull request, and the exact prompt the runner uses.

## Design

### Server

**Tables** (appended to `SCHEMA` in `server/db.ts`, `CREATE TABLE IF NOT EXISTS`). No `CHECK` on value lists that will grow; the domain validates them.

- `task_execution_config(task_id PK → tasks ON DELETE CASCADE, agent_profile, model, effort_level, set_at)`. A null column means "the runner's default". A row exists only while something is set, like `task_priority`.
- `task_runtime(task_id PK → tasks ON DELETE CASCADE, runner_id, execution_location, agent_profile, session_id, cloud_session_url, state, item_key, attempts, detail, started_at, updated_at)`. `state` is `running`, `stopped`, `waiting` (for another task's pull request) or `gave_up`; `detail` says why in words. `execution_location` is `local_mac` in Phase 1. It has more columns than the brief's sketch because the session id, the attempts and the reason a task is not moving must be visible to the owner on the phone.
- `runners(id PK, info, last_seen_at)`. `info` is JSON: host name, version, served projects and how each delivers (`pr` or `branch`), drivers and their health, `max_active_tasks`, how many runs are going, paused, stopped. A runner is **connected** when `last_seen_at` is under 90 seconds old and it did not say it is stopping.
- `oauth_refresh_grace(old_token_hash PK, new_access_hash, new_refresh_hash, until)`: see Auth.

**Types** (`server/domain/types.ts`):

- `AGENT_PROFILES = ['claude', 'claude2', 'manual']`.
- `EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']` (what the CLI accepts).
- `AGENT_MODELS = ['fable', 'opus', 'sonnet', 'haiku']`.
- `RUNTIME_STATES = ['running', 'stopped', 'waiting', 'gave_up']`, `DELIVERIES = ['pr', 'branch']`.
- `ExecutionConfig { agent_profile, model, effort_level }`, each null when not set.
- `Runtime { runner_id, host, execution_location, agent_profile, session_id, cloud_session_url, state, item_key, attempts, detail, started_at, updated_at }`.
- `RunnerInfo { id, host, version, projects: { name, deliver }[], drivers: { name, ok, detail }[], max_active_tasks, running, paused, last_seen_at, connected }`.
- `RunnerItem`: an `ActionItem` plus `project`, `key`, `execution`, `runtime`, `deliver`, `prompt`, `git` (the recorded Git context) and `waits_for_prs` (for every task it waits for that has one: `{ task_id, pr_url }`).
- `TaskDetail` and `TaskSummary` gain `execution` and `runtime` (null when the task never ran on a runner).

**Domain** (`server/domain/tasks.ts`, inside `createDomain`), following the priority pattern:

- `setExecution(taskId, raw)`: the owner's, any status, emits a change. All three null removes the row. Refusals: "Run by must be claude, claude2 or manual.", "Model must be fable, opus, sonnet or haiku.", "Effort must be low, medium, high, xhigh or max."
- `runnerHello(raw)`: upserts the runner, creates any served project that does not exist yet (reuses `registerProject`), and emits a change for each served project so the web's runner line updates. With `stopping: true` the runner reads as not connected at once. A hello that says nothing new is only a heartbeat and emits nothing. A runner that dies says nothing at all, so each hello sets a timer for the moment the runner would count as gone; when it fires and the runner is still quiet, the served projects get a change, and the pages and a waiting `/pm:work` session hear of it.
- `runnerOf(project)`: a connected runner that serves the project, else the one that served it last. Should two connected runners serve the same project, the one with the lower id is its runner and gets its tasks; the other gets none of them.
- `runnerQueue(runnerId, haveTaskIds?)`: the runner's tasks in every project it serves, in one list, sorted by stage, priority, task id. It reuses the ranking in `actionable()`, refactored so the rank is shared. A runner that never said hello is refused (409), on the queue and on a runtime report alike. Beside the items it answers, for the task ids the runner says it has worktrees for, each one's `status` and `pr_url`, so the runner can tidy up.
- Each item carries a `key` that names the step:

  | Task is | Key |
  |---|---|
  | a queued draft | `claim` |
  | planning, no unread message | `plan:<number of revisions>` |
  | planning, accepted-on-hold or in progress, with an unread message | `msg:<newest unread message id>` |
  | accepted, not on hold | `start:<accepted revision id>` |
  | in progress | `build:<accepted revision id>` |
  | in review with an unanswered check request | `check:<message id>` |

- `setRuntime(taskId, raw)` (from the runner) and `retryRuntime(taskId)` (from the owner: only when the runner gave up; clears that and the attempts). Both emit.
- A task is **the runner's** when a connected runner serves its project, its profile is not `manual`, and one of these holds: it is a queued draft, a runner has run it before (it has a `task_runtime` row), or the owner picked a runner profile for it.
- So a task that a `/pm:work` session already started stays by hand until the owner sets "Run by" to a runner profile. The runner then uses the branch recorded in `task_git` when that branch exists in the repository and is not checked out elsewhere, and starts from the default branch otherwise. Uncommitted work in another checkout is not carried over; the ⓘ text says so.
- Switching a runner's task to "Me by hand" changes nothing on disk: the task page already shows the branch and the worktree path.
- `actionable(project)` as MCP uses it (`wait_for_activity`, the "other tasks" hint in `report_progress`) leaves the runner's tasks out, so a `/pm:work` session and the runner never build the same task. With no runner connected, nothing changes.
- A `running` row whose runner is not connected reads as `stopped`.
- `createDomain` takes an optional `now` (milliseconds) so tests can move the clock past the 90 seconds.

**Texts** (`server/domain/render.ts`):

- `renderRunnerPrompt(input)`: the whole prompt the runner passes to the CLI. The runner adds nothing to it. It:
  - says the session was started by the runner to do one step of one task, with nobody watching;
  - names the project and the task, and repeats the task's existing next-step text (`nextStepFor`);
  - says the session is in a worktree made for the task, on the task's own branch, and must report branch, worktree path and commits;
  - for a task whose plan is accepted or in progress, says how to hand in. With pull-request delivery: commit, bring the branch up to date with the default branch, run the tests, push, open a pull request, pass its URL as `pr_url` to `submit_for_review`, and never merge it. With branch delivery: the same without the push and the pull request, passing `commit_sha`;
  - says the call is checked first and refused, with what to fix, until those hold;
  - says that after a rebase the task's own branch may be pushed with `git push --force-with-lease`, to update a pull request that already exists, and that no other branch is ever force-pushed;
  - says: work only on this task, do not call `wait_for_activity`, end your reply when the step is done or the task waits for the user.
- One sentence for `wait_for_activity` when a runner serves the project: "A runner starts agents for this project by itself; only tasks set to run by hand are listed here."

**Runner routes** (new `server/runnerApi.ts`, `runnerRouter(domain, problems)`):

| Route | Purpose |
|---|---|
| `GET /runner/events` | The same stream as `/api/events`. That handler moves into a shared function |
| `GET /runner/queue?runner=<id>&have=<task ids>` | `{ items: RunnerItem[], tasks: { id, status, pr_url }[] }` |
| `PUT /runner/hello` | Presence, served projects, driver health. `stopping: true` on a clean stop |
| `PUT /runner/tasks/:id/runtime` | The runner reports a run's state |
| `POST /runner/problems` | `{ level, where, message, context }` recorded with `source: 'runner'`, rate-limited like browser reports |

Mounted in `server/app.ts` beside `/mcp`: in public mode as `app.use('/runner', auth.requireRunner, express.json(...), runnerRouter(...))` before the owner-cookie wall; in local mode with no auth, like `/mcp` there.

**Owner routes** (`server/api.ts`): `PUT /api/tasks/:id/execution`, `POST /api/tasks/:id/runtime/retry`, `GET /api/tasks/:id/runner-prompt` (`{ text, key }`, or `{ text: null, reason }` when the runner would start no agent for the task now), and `runner` (a `RunnerInfo` or null) on each project in `GET /api/projects`.

**Auth** (`server/auth.ts`):

- `requireRunner = requireBearerAuth({ verifier: provider, requiredScopes: ['runner'], … })`, exported on `Auth`.
- **The scope is not advertised.** The SDK publishes `scopes_supported` in the metadata for `/mcp`, and its client asks for whatever is listed there, so advertising `runner` would hand it to every Claude session. The runner asks for it explicitly; nothing else does.
- The two kinds of token do not overlap: a token with the `runner` scope is refused on `/mcp` (403), and a token without it gets 403 on `/runner`.
- At approval, only the known scope is stored; anything else asked for is dropped.
- A refresh keeps the scopes the token was granted. One that asks for any other set is refused (`invalid_scope`) before anything is used up: with a single scope, dropping it would not make a lesser token but a session's token, which opens `/mcp`.
- The consent page changes its sentence when the client asks for `runner`: "…wants to run agents for your tasks. It can read the work queue and report run status. It cannot answer questions, accept plans or mark tasks done."
- `checkResource` stays as it is: the runner's sign-in names `/mcp` as its resource, like every other client.
- **A grace period on refresh.** Today a refresh token dies the moment it is exchanged, so a response lost on the network signs the client out for good. For an unattended runner that means someone has to sit at the Mac. Change: the old refresh token stays usable for 60 seconds, or until a token issued in its place is first used, whichever comes first. Using it again in that window issues a new pair and cancels the pair that was lost; the window is not extended. Tokens are stored only as hashes and the schema takes no new columns, hence the `oauth_refresh_grace` table. It helps every client, Claude sessions included. The cost: for that minute, or until the client first uses its new token, a copy of the old refresh token still works, and would take the session over. A second use is therefore recorded on the Problems page each time. Returning the same pair again instead would need the tokens stored in clear.

**MCP** (`server/mcp.ts`): no new tool. `INSTRUCTIONS` gains rule 13: a session started by the runner works only on the task its prompt names and never calls `wait_for_activity`. `workPrompt()` and `plugin/commands/work.md` do not change, so the plugin version stays.

**Problems**: `ProblemSource` gains `'runner'`, with its label on the server and on the Problems page.

### Web

- `pages/TaskDetail.tsx`: an `ExecutionEditor` in the `.task-meta` row, built like `PriorityEditor`: "Run by" (Runner's default, claude, claude2, Me by hand), model, effort. It saves optimistically and rolls back on error.
- A `RunTag` beside `StatusBadge` on the task page, list rows and board cards: "Running on mac-mini".
- When the runner gave up: a callout with the last error and a **Try again** button. When it waits for another task's pull request: a quiet line with the reason.
- A second `<details className="block claude-view">` under "What Claude sees": **What the runner tells the agent**, loaded from `/api/tasks/:id/runner-prompt`.
- `web/src/runnerLine.ts` (pure, tested like `presence.ts`): "A runner on mac-mini serves this project (1 of 2 running)." / "The runner on mac-mini was last seen 12 min ago." `components/Presence.tsx` shows it, and with a connected runner the "run /pm:work again" warning is not shown.
- `components/Explanations.tsx`: `ExecutionInfo` and `RunnerInfo`.
- `web/src/api.ts`: `setExecution`, `retryRun`, `runnerPrompt`; `ProjectInfo` gains `runner`.

### Runner (`runner/`)

TypeScript run directly by Node 24. No build, no new dependencies (zod and the MCP SDK are already the repository's).

| File | Does |
|---|---|
| `index.ts` | Commands: `run`, `login`, `add <path>`, `doctor`, `install`, `uninstall`, `status`, `retry <task>` |
| `config.ts` | `~/.plandesk/config.json`, validated with zod; reloaded when the file changes. `PLANDESK_HOME` moves the folder (tests use it) |
| `auth.ts` | Hosted mode: dynamic client registration, PKCE with a loopback redirect, refresh with one request at a time and the new tokens written to disk before use (`credentials.json`, mode 0600). Local mode: nothing |
| `client.ts` | The five `/runner` calls, with the token |
| `events.ts` | Reads the event stream with `fetch`; reconnects with backoff from 1 s to 60 s with jitter |
| `scheduler.ts` | Pure: queue + running + config → which runs to start. Skips `manual`, `gave_up`, unknown projects, running tasks, rate-limited profiles |
| `lock.ts` | The per-repository file lock |
| `worktree.ts` | One worktree per task at `~/.plandesk/worktrees/<project>/task-<id>`, branch `pm/<id>-<slug>`, from the remote's default branch after a fetch, created with `--no-track`. Removes it (never forced) when the task is done or closed, the worktree is clean, and its pull request is merged or closed. Never deletes a branch |
| `drivers.ts` | `AgentDriver { name; check(); start(run) }` and `ClaudeDriver`; the pure parts (the argument list, the stream reader) are functions of their own |
| `run.ts` | One run from start to verdict |
| `loop.ts` | The runner itself: hello, events, sync, the runs in flight, give-up |
| `gate.ts` | The `PreToolUse` hook command |
| `launchd.ts` | Writes `~/Library/LaunchAgents/com.plandesk.runner.plist` (`KeepAlive`, `RunAtLoad`, absolute paths, a `PATH`) and loads it |
| `doctor.ts` | The checks behind `doctor` and each driver's health in hello |
| `status.ts` | Writes `~/.plandesk/status.json` atomically for the menu bar app |

**A run.** `claude -p <prompt>` with `--session-id <uuid>` the first time and `--resume <uuid>` after, plus `--model`, `--effort`, `--permission-mode`, `--permission-prompts none`, `--allowedTools mcp__<server>`, `--settings <generated hook file>`, `--output-format stream-json --verbose`, standard input closed, and `CLAUDE_CONFIG_DIR` in the environment when the driver has a `config_dir`. With `strict_mcp`: also `--strict-mcp-config --mcp-config` naming Plan desk's `/mcp`. Output goes to `~/.plandesk/logs/` untouched.

**What the runner reads from the CLI, and what it never reads.** Only process health: the `system/init` event (is Plan desk's MCP server connected?), rate-limit events (rejected, and when the limit resets), an `assistant` event's `error`, and the final result's error fields. Whether the step got done is always answered by Plan desk: the item's `key` is gone or it is not.

**Attempts.** The runner counts attempts per task and key and reports them in `task_runtime`, so a restarted runner continues the count from the queue. A new key starts at zero. After three failed attempts on one key it reports `gave_up` with the last error and files a Problem.

**Usage limits.** A rejected rate-limit event marks that profile as limited until its reset time. The next attempt resumes the same session on the other profile; both profiles share one session store on this Mac. With both limited, the runner waits and says so in its status. A run cut short by a limit does not count as a failed attempt.

**Permissions.** A `-p` run denies anything that would prompt, so each driver has a `permission_mode`, default `auto` (the classifier the owner already uses). `bypassPermissions` is never a default.

**The gate.** The generated settings file has one `PreToolUse` hook, matcher `^mcp__.*__submit_for_review$`, with a long `timeout` and `onFailure: "block"`. `gate.ts` changes nothing in the repository. It first confirms the worktree is on the branch the runner made it for; on any other branch it refuses and gives no advice about pushing. Then it checks, in this order:

1. everything is committed;
2. after a fetch, the branch contains the tip of the default branch;
3. the repository's `test_command` passes (skipped, and said so in the marker, when none is set);
4. with pull-request delivery: the pushed branch equals the local one, and the call carries a `pr_url`.

When a check fails it exits 2 with what is wrong and what to do ("rebase onto origin/main, resolve the conflicts, then `git push --force-with-lease` this branch"), which Claude sees, so the agent fixes it in its own session. On success it writes a marker. If a task reaches review with no marker for that run, the runner files a Problem, because a settings file that fails validation is ignored silently in `-p` mode.

**One git operation at a time per repository.** Two tasks in one repository share its refs and objects, and a concurrent `git fetch` or `git worktree add` can fail on a lock. `worktree.ts` serializes fetch, worktree add and worktree remove per repository path. The gate's fetch runs in another process (the hook), so the lock is a file under `~/.plandesk/locks/`, taken by both, with a short retry when git still reports a lock. Agents' own commits and rebases happen in their own worktrees and need no lock.

A crash must never leave a repository locked. The lock file is created exclusively (`wx`) and holds the owner's PID and the time it was taken. A waiter takes the lock over when that PID is no longer alive, or, as a fallback for a reused PID, when the lock is older than 10 minutes (longer than any fetch the runner allows; fetches get a timeout below that). The takeover replaces the file by rename, so two waiters cannot both win.

**Delivery.** `pr` when the repository has a GitHub remote, `branch` (nothing is pushed) otherwise; a repository can be set to `branch` by hand.

**Tasks that wait for another.** Plan desk's hold ends when the other task is done. Before the runner starts a build, it also asks GitHub whether each awaited task's pull request is merged (`gh pr view`, which also covers squash merges). Until then it reports `waiting` with the reason and checks again on its next sync. A waited-for task without a pull request is not checked.

**Staying up.** `caffeinate` as above. On a clean stop the runner stops its children and reports `stopped`. On start it stops leftover children recorded by a crashed predecessor; their sessions resume later. Runs longer than `run_timeout_minutes` (default 120) are stopped and count as a failed attempt.

**Config** (`~/.plandesk/config.json`): `server`, `max_active_tasks`, `default_profile`, `paused`, `run_timeout_minutes`, `drivers` by profile name (`command`, `config_dir`, `permission_mode`, `mcp_server`, `strict_mcp`), `repos` by project name (`path`, `test_command`, `deliver`).

### Menu bar app (`apps/macos/`)

A Swift package, built with `swift build` and wrapped into `PlanDesk.app` by `scripts/bundle.sh` (`LSUIElement`, ad-hoc signed). An Xcode project arrives in Phase 3, when extensions need one.

- `Sources/PlanDeskCore`: Codable models for `status.json` and `config.json`, file watching, the launchd calls. Tested with Swift Testing.
- `Sources/PlanDesk`: a `MenuBarExtra`. It shows the connection (connected, reconnecting, sign-in needed), the running tasks, the number waiting, each profile's health, and the last problem. Actions: Open Plan desk, Pause and Resume, Sign in, Add repository, Maximum tasks at once, Start at login, Quit.
- It never talks to Plan desk itself. It reads the status file and edits the config file. Sign in and Add repository run the runner's own commands.
- It is small on purpose: no task list of its own, no notifications beyond "Sign in again", no audio, no window besides a settings sheet. Everything about tasks stays in the web UI.

## Verification

- `npm run typecheck`, `npm test`, `npm run build` after every step; `swift build` and `swift test` in `apps/macos`.
- **End to end, local mode**: a Plan desk on a temporary data folder, the runner in the foreground, a scratch repository with a local bare remote (`branch` delivery). Write a task and send it; watch it get planned with no terminal loop; accept; watch the build, the gate (once with a failing test, once behind the default branch, once passing) and the hand-in.
- **Pull requests, for real**: the first dogfood task on this repository opens a real pull request, which the owner merges or closes. A second task set to wait for the first must not start building until that merge.
- **Failure drills**: stop the server mid-run and restart it (the runner catches up); kill the runner mid-run (launchd restarts it, the session resumes); a fake driver that reports a rate limit (handoff to the other profile); a fake driver that always fails (give-up, Problem, **Try again**).
- **Hosted mode**: after the owner deploys the server and web steps, `login` against the hosted app; the runner token is refused on `/api/...` and a Claude session's token is refused on `/runner/...`.
- **Under launchd**: `install`, log out and in, confirm the runner is up, the Mac stays awake, and `doctor` passes for both profiles.
- **Dogfood gate**: the runner works this repository and one other for a week before Phase 2 is designed.

## Known limits and risks

- A LaunchAgent runs only while the user is logged in, and the CLIs need the login keychain. The Mac mini needs automatic login; the README says so, and names `sudo pmset -a autorestart 1` for power cuts (the owner runs it).
- If the runner's sign-in is lost anyway (90 days offline, or the owner removes the client), it shows "Sign in again" in the menu bar; it cannot report that to Plan desk, and signing in needs someone at the Mac.
- Sessions are kept 30 days. A task idle for longer starts a fresh session; `get_task` still gives it the whole history.
- For the seconds after a server restart, before the runner says hello again, a `/pm:work` session could pick up one of the runner's tasks. `claim_task` cannot be doubled; an accepted plan could be.
- The gate's messages (a conflict, a failing test) are written on the Mac, not by `render.ts`. They are tool feedback: fixed sentences plus the command's own output.
- A CLI update can change flags or event shapes. `doctor` records the version, and the runner reports a Problem when a run fails before its `system/init` event.
- Resuming a session under the other profile is not yet proven by a run (see the spikes). Until it is, the fallback above covers it: a resume that finds no session starts a new one.

## Later, not in this design

- Cloud offload and `task_locality`; a spike on a supported unattended start comes first.
- Phase 2: bake-offs, roundtable, the context pack, the local MCP server, more CLIs, the cohesion and risk-header rules in the work prompt. The addendum saved with the brief is input to that design, with three points that need the owner's decision then.
- Phase 3: audio capture, the iOS app, `packages/swift-core`.
