# Phase 1 additions: no merging by agents, chosen tool servers, the live agent and git view (design)

Part of Phase 1 in the owner's prompt (`docs/promt.md`, updated 12 Dec 2026). The runner design (`2026-12-11-runner-design.md`) and the settings window design (`2026-12-12-app-settings-design.md`) still hold. This document adds three things to them, and changes nothing they decided unless it says so.

## Why

The owner used the runner on real work for the first time on 12 Dec 2026 and asked for three changes before Phase 1 counts as finished:

1. **Agents must not be able to merge or push to main.** The runner only refuses the plain `gh pr merge` command today. Nothing stops an agent from `git push origin HEAD:main`, and GitHub cannot stop it either: agents push with the owner's own GitHub login, which can bypass branch protection, and the free plan has no branch protection for private repositories at all.
2. **Lean runs without losing tools.** The existing switch (`strict_mcp`) loads only Plan desk's server, which also takes away Playwright, which task #31's agent used 25 times to check its UI work in a browser. Measured on 12 Dec: the account's 11 servers add about 13,000 tokens to every turn (41,400 against 28,500 with none).
3. **Watching an agent work, and its git state.** On the task page, live: what the agent thinks, says, reads, edits and runs, and where its work stands in git (branch, worktree, commits, the diff). Cursor and Claude Code's desktop app are the reference, not a template.

## Goals

- An executor agent can push its task's own branch and nothing else, and cannot merge a pull request. The repository's own git hooks keep working.
- Each Claude account can be limited to Plan desk plus chosen tool servers, set in the settings window.
- The task page shows, live and on a phone, the activity of the runner's runs for that task and a git view of its worktree, including changes not committed yet.

## Non-goals

- Stopping or steering the agent from the view. **Message Claude** already does the steering; a stop button is later.
- Runs started by hand with `/pm:work` in a terminal. Those tasks keep today's line (branch, pull request, commit, worktree as Claude reported them).
- Screenshots the agent takes, and the full raw log. Both stay on the Mac.
- Making the merge block hold against an agent that tries to get around it. Phase 2 does that by taking GitHub write access away from executors (`docs/promt.md`, Merge Roles).
- Anything of Phase 2: the orchestrator, more agents, subtasks.

## Anti-goals

- The view must not slow the agent or get in its way: no git locks taken in its worktree, no waiting on Plan desk.
- No secrets on the server: what the view stores is cut to size and has known secret shapes blanked out.
- The view must not reach Claude. It is never part of what an agent reads, so `render.ts` stays the only place that writes for agents.

## Constraints (from the project's rules)

- No new dependency in `package.json`; the Swift package has none either.
- Schema: `CREATE TABLE IF NOT EXISTS` only, no migrations.
- Every state change and its guard lives in `server/domain/tasks.ts`.
- The menu bar app never talks to Plan desk.
- `bypassPermissions` is never a default; `workPrompt()` and `plugin/commands/work.md` do not change.
- Tests never start the real `claude`; they use the stand-in CLI and scratch folders.

## What was checked before this design (12 Dec 2026, Claude Code 2.1.346, git 2.54)

| Question | Result |
|---|---|
| Does a run's stream carry Claude's thinking? | Not by default: 103 of 104 thinking blocks in task #31's runs had no text, only a signature. With `"showThinkingSummaries": true` in the run's settings, a test run returned a 445-character summary. |
| Can a run load only some of the account's tool servers? | Yes. `"allowedMcpServers": [{"serverName":"pm"},{"serverName":"playwright"}]` in the run's settings loaded those two only: 67 tools and 30,300 tokens on the first turn. |
| How big is a readable feed? | Task #31's raw logs: 31 MB. Its messages, thinking, tool calls with inputs cut to 4 KB and results cut to 2 KB: about 280 KB. |
| Do the served repositories use their own git hooks? | clickshield does (husky, `core.hooksPath=.husky/_`); the other three do not. |
| Does git read settings from the environment? | Yes, `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` (git 2.31 and later). |

## Approaches

### Stopping agents from merging and pushing to main

| Option | Trade-off | Decision |
|---|---|---|
| Protect `main` on GitHub | Free for nothing: agents use the owner's login, which bypasses protection unless "include administrators" is on, and that also blocks the owner's own pushes (this repository deploys from a push to `main`). Not possible for private repositories on the free plan | Rejected (stays an optional extra) |
| **A guard on the Mac: git refuses any push but the task's branch, and a hook refuses merge commands** | Small, and stops every ordinary push and merge, including by mistake. An agent set on getting around it could, for example with `curl` and the login's token | **Chosen for Phase 1** |
| Executors get no GitHub write access; the runner pushes and opens the pull request | Holds against anything. But the hand-in changes shape (the agent opens no pull request) and the gate needs credentials the agent lacks | Phase 2, where the orchestrator needs exactly this |

### Lean runs

| Option | Trade-off | Decision |
|---|---|---|
| `strict_mcp` only (today) | All or nothing: lean, but agents lose Playwright | Kept as it is, folded into the new setting |
| Read each server's configuration from the account's files and pass the chosen ones | Depends on Claude Code's private files | Rejected |
| **A list of allowed servers per account, passed as `allowedMcpServers` in the run's settings** | Uses the CLI's own setting; the runner needs only the servers' names | **Chosen** |

### The agent and git view

| Option | Trade-off | Decision |
|---|---|---|
| **The runner sends a compact feed and git snapshots to Plan desk; the task page shows them live** | Works on a phone and in the hosted app, where the owner reviews. Costs a table, two runner routes and a section of the task page; what is stored on the server is cut, cleaned and deleted after a while | **Chosen by the owner** |
| A viewer on the Mac only, opened from the menu bar app | Full detail and nothing leaves the Mac. Not on the phone; a second place to look | Rejected |
| Activity in Plan desk, the diff from the pull request on GitHub | Less to build, but no diff before the push and never the uncommitted work | Rejected |

## Design

### 1. The merge and push guard (`runner/`)

Every run the runner starts gets two guards. Both refuse with a sentence that says what to do instead: hand the work in with `submit_for_review`; the owner merges.

**Pushes: a `pre-push` hook only the runner's runs use.**
- The run's environment points git's `core.hooksPath` at a folder the runner writes, `~/.plandesk/hooks/`, through `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_0`, `GIT_CONFIG_VALUE_0`. It also carries `PLANDESK_TASK_BRANCH`, the branch the runner made the worktree for (the one the gate already trusts, `task-<id>.branch`). Nothing in the repository's configuration changes.
- `pre-push` checks only pushes to the task's own repository: the destination URL git gives the hook, tidied (scheme, user name, a trailing `.git` or `/`, letter case of the host), equals the repository's `origin`, tidied the same way. Pushes anywhere else pass on to the repository's own hook: a project's tests may push to scratch repositories they make (this repository's tests do), and the agent's commands and the gate's `test_command` inherit the run's environment.
- For a push to the task's repository, it refuses unless every ref updates `refs/heads/<the task's branch>`. A force push of that branch passes (the prompt allows a force push with a lease). Deleting a remote branch, pushing a tag, `--all` and `--mirror` are refused.
- The guard is the runner's agents' only. A push the owner makes by hand from a task's folder is not checked: the variables are not set in the owner's terminal.
- Every other hook in that folder, and `pre-push` once it passed, runs the repository's own hook of that name, if there is one: from the repository's own `core.hooksPath` (read with `git config --local`), else from `hooks/` in the repository's git folder. So husky in clickshield still runs. A hook the repository does not have is a pass.
- The hooks are plain `sh` scripts the runner writes at start (its own files, rewritten each start), so they work without Node on the path.

**Commands: a `PreToolUse` hook on `Bash`.** It refuses a command that:
- runs `gh pr merge` (already in the deny list, kept), or calls GitHub's merge endpoint through `gh api` or `curl` (a path ending in `/merge`);
- is a `git push` with `--no-verify`, or a `git push` that overrides git's hooks or settings (`-c core.hooksPath`, `GIT_CONFIG_*` set on that command, `--git-dir`/`--work-tree` pointing elsewhere). Other commands that mention those words pass.

It is a pattern check on the command text: it catches the plain forms, which is what an agent writes by mistake. Its refusals go to the run's log and, like the gate's, back to the agent as the tool's answer.

### 2. Allowed tool servers (`runner/`, the settings window)

- A driver gets an optional `mcp_servers`: a list of server names. Left out (the default) means every server the account has, as today. A list means Plan desk's own server (`mcp_server`, always allowed) plus those.
- The run's settings file gets `allowedMcpServers` with those names. `strict_mcp` keeps working as before; the settings window shows it as the "Plan desk only" choice of the new control, and saving a choice there writes `mcp_servers` and sets `strict_mcp` to false.
- **Which servers an account has:** the runner adds the server names of each run's `system/init` event to a list per account in `~/.plandesk/servers.json`, and keeps every name it has seen. A run limited to a list reports only the servers it loaded (checked 12 Dec), so a name seen once stays. `config` prints them as `servers_seen` beside the settings. Before an account's first run there are none.
- **The settings window**, Accounts: "Tool servers: All · Plan desk only · Plan desk and…" with a tick box per server seen and per server already in the list, and a field to add a name the runner has not seen yet. `set` and `remove` follow their rules from the settings design: the window sends a change, the runner checks it.

### 3. The agent and git view

#### On the Mac: the feed

- Every run's settings also get `"showThinkingSummaries": true`.
- While the CLI writes its stream, the runner turns each event into short entries, besides keeping the full log as today:

| Entry | Shows | Cut to |
|---|---|---|
| `run` | the start of a run (step, account, model, effort, a new or resumed session) and its end (how it ended, how long, its cost and tokens from the result event) | — |
| `thinking` | the summary of a thinking block | 4 KB |
| `text` | what the agent says | 8 KB |
| `tool` | a tool call: its name and a short form of its input (the file, the command, the pattern, a Plan desk tool's main arguments) | 4 KB |
| `edit` | an `Edit`, `MultiEdit` or `Write`: the file and its change as a unified diff | 16 KB |
| `result` | a tool's answer: ok or error, and its first lines; an image becomes "[image]" | 2 KB |
| `gate` | the hand-in gate's answer: passed, or what it refused | 2 KB |

- **Secrets:** every entry passes through one `redact` before it leaves the Mac: the shapes `problems.ts` already blanks (bearer tokens, `sk-…`), plus GitHub tokens (`ghp_`, `gho_`, `ghs_`, `github_pat_`), AWS access keys, private-key blocks, and `password=`/`token=`/`secret=` values.
- **Sending:** entries go in batches, at most every 2 seconds and at most 200 KB a batch, to `POST /runner/tasks/:id/activity`. If Plan desk does not answer, the runner keeps at most 2 MB of unsent entries per run and drops the oldest beyond that, sending a `run` note that says how many were left out. A run never waits for this.

#### On the Mac: git snapshots

- After a tool result that may change files (`Edit`, `MultiEdit`, `Write`, `Bash`), at most once every 5 seconds, and when a run ends, the runner reads the worktree and sends `PUT /runner/tasks/:id/git`:
  - the branch, the base (`origin/<default branch>`, the gate's base), how far ahead and behind;
  - the worktree's folder;
  - the commits on the branch since the base, newest first, at most 30 (hash, subject, time);
  - the changed files since the base, the uncommitted and untracked ones included, each with its status and lines added and removed;
  - the diff, file by file, at most 64 KB a file and 400 KB in all; a binary file, or one past the limit, is named with its counts only.
- Git runs with `GIT_OPTIONAL_LOCKS=0` and only reads, so it never holds a lock the agent needs. A snapshot that fails is skipped; the next one tries again.

#### On the server

- **Tables:** `task_activity` (task, run id, sequence number, time, kind, the entry as JSON) and `task_git_view` (task, the latest snapshot as JSON, time). Both are deleted with their task.
- **Routes** (runner scope, like the other `/runner` routes): `POST /runner/tasks/:id/activity` and `PUT /runner/tasks/:id/git`. The domain accepts them only from a connected runner that serves the task's project, checks each entry's kind and cuts each field to the table above. These two routes take bodies up to 512 KB; the others keep 256 KB.
- **Keeping it small:** per task at most 5 MB of activity; past that the oldest runs go first. Activity and the snapshot of a task that is done or closed are deleted 30 days later.
- **Live:** a new batch or snapshot emits its own event type on `/api/events`, `{"type":"agent","taskId":…}`, which only the task page listens to: the lists do not reload on every batch. The runner's own stream (`/runner/events`) does not carry it.
- **Reading** (owner only, like all of `/api`): `GET /api/tasks/:id/activity?after=<seq>` (entries after that one, at most 500) and `GET /api/tasks/:id/git-view`.

#### In the browser: the task page

- A section **Agent**, shown when the task has activity or a snapshot, under the title line. While a run is going it opens by itself and its heading carries a live dot.
- Two parts, side by side on a wide screen and as two tabs on a phone:

```
Agent ●                                         Changes (2)
Run 2 · Building · claude2 · Opus 5.5 · 14 min  pm/31-fix-chart-crosshair ← origin/main · 2 ahead · 0 behind
  💭 The crosshair is synced through…    ▸      worktree ~/.plandesk/worktrees/shop/task-31 · 1 file not committed
  📄 Read web/src/chart/sync.ts                 a1b2c3d Sync crosshair across panes · 12 min ago
  ✏️ Edit web/src/chart/sync.ts  +12 −3   ▸     M web/src/chart/sync.ts   +12 −3   ▸ diff
  ▶  npm test   ✓ 41 s                    ▸     A tests/sync.test.ts      +40      ▸ diff
  🔧 report_progress "Sync works, adding tests"
  💬 Tests pass. Pushing the branch next.
  ● working…                     [Jump to latest]
Run 1 · Planning · claude2 · 3 min · done  ▸
```

- **Activity:** grouped by run, newest run open and older runs folded. Long thinking, outputs and diffs are folded to a line. The list follows the newest entry until the owner scrolls up; then **Jump to latest** brings it back. While the page is open, new entries come in over the live event.
- **Changes:** the snapshot, with the time it was taken. A file opens its diff, coloured line by line (no library: unified diff text, one line per row). The pull request and commit links stay where they are today.
- Plan desk's own tool calls show by their plain names (**report_progress**, **submit_for_review**), with what they sent.

## Verification

- **Node tests** (`npm test`):
  - the feed: a recorded stream from the stand-in CLI and a written fixture with thinking, text, every tool kind and an image result give the expected entries, cut to size, and secrets blanked;
  - sending: batches by time and size; with Plan desk down, the run goes on and the dropped count is reported;
  - git snapshots in a scratch repository with a local bare remote: ahead and behind, commits, a modified, an added, a deleted and an untracked file, a binary file, the size limits, and no `index.lock` left;
  - the guard in a scratch repository with a bare remote: pushing the task's branch passes (also with `--force-with-lease`); pushing `main`, `HEAD:main`, a tag, a deletion and `--all` are refused; a push to another repository (a scratch remote a test makes) passes; the same remote written another way (`.git` added, another letter case in the host) is still checked; a repository hook (pre-commit and pre-push, husky-style `core.hooksPath`) still runs; the command hook refuses `gh pr merge`, `gh api …/merge`, `git push --no-verify` and a push with a hooks override, and lets ordinary commands through;
  - this repository's own `npm test` passes with the guard's environment set, as the gate runs it;
  - the run's settings: `showThinkingSummaries`, `allowedMcpServers` with and without a list, the Bash hook beside the gate;
  - the server: only a connected runner serving the project may post; kinds and sizes are checked; the 5 MB cap and the 30-day removal; the `agent` event reaches `/api/events` and not `/runner/events`; the owner reads entries after a sequence number;
  - the `config` output with `servers_seen`, compared with the Swift fixture byte for byte as today.
- **Swift tests** (`swift test`): the tool-server control in the settings model: all, Plan desk only, a chosen list, a file with `strict_mcp`.
- **By the owner**: watch a real run on the phone; a hand-in in clickshield still runs husky. The guard is checked by the tests: a push the owner makes by hand is not guarded (see above).

## Known limits

- The guard stops ordinary pushes and merges, not an agent determined to get around it. Phase 2 removes GitHub write access from executors.
- Thinking shows as Claude Code's summaries, not the whole thinking.
- The view shows runs the runner started. A task built by hand in a terminal has today's git line only.
- A snapshot is up to 5 seconds behind the worktree.

## Decided by the builder (the owner may change these)

- The 30-day removal and the 5 MB cap per task.
- Screenshots are left out of the feed in Phase 1.
- `strict_mcp` stays in the file format; the window offers it as "Plan desk only".
- The view is one section with two parts, not a new page.
- From the builder check (12 Dec): the guard checks only pushes to the task's own repository; it guards the runner's agents, not the owner's terminal; the runner keeps every server name it has seen per account, and the window takes a typed name too.
