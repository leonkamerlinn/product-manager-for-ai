# Review request: is Plan desk complete?

You are reviewing a software project called **Plan desk** (repository `product-manager-for-ai`). Below is a full description of what it is supposed to do. Your job is to check whether everything described is actually built, works, and is tested, and then to suggest how to make the workflow and the user experience better.

This description was written on 12 December 2026 from the project's documentation and code at commit `552bf8c` on `main`. Cloud identifiers, addresses and secrets are left out on purpose.

---

## Part A. How to work

**If you can read the repository** (for example, Gemini CLI started in the checkout, or the code attached):

1. Verify every claim in Part B against the code. For each one, find where it is implemented and which test covers it. Cite `file:line`.
2. Run the checks, if you can run commands. Expected baseline at `552bf8c`: all pass, 585 Node tests, 60 Swift tests.
   ```sh
   npm install
   npm run typecheck
   npm test
   npm run build
   cd apps/macos && swift build && swift test   # macOS only, Swift 6.2+
   ```
3. Do not change any file, commit, push, or open pull requests. Do not run the runner's `install`, `uninstall`, `login` or `run` commands, do not touch `~/.plandesk`, and do not send requests to any hosted Plan desk. Tests create their own temporary folders; that is fine.

**If you cannot read the repository**, say so in the first line of your answer. Then review the description itself: gaps, contradictions, rules that look risky, and UX problems. Do not guess what the code does.

**In both cases:**
- Do not report anything under "Out of scope" (Part C) as missing.
- Part D lists problems that are already known. Say whether each is still there; do not report them as new findings.
- When you are not sure, write "not verified" rather than guessing. Never invent file names, functions or test names.
- Answer in the format of Part E.

---

## Part B. What the software is supposed to do

### B1. The product in one paragraph

Plan desk is a small app for planning software work with Claude (Anthropic's coding agent, Claude Code). One person, the **owner**, writes issues and features, with screenshots, in a web app. Claude connects to the app over **MCP** (Model Context Protocol), claims a task, investigates the code without changing it, and submits a **plan** with **questions**. The owner answers, comments and accepts the plan in the browser. **Claude may only implement after the owner accepts.** When Claude finishes, it hands the work back for review, often with a test checklist. The owner tests and marks it done.

Who takes part:
- **The owner:** the only human user. Uses the web app (computer or phone).
- **Claude sessions:** Claude Code in a terminal, working through the app's MCP tools. The `pm` plugin gives them the command `/pm:work`, which loops through the work.
- **The runner (optional):** a program on the owner's Mac that starts a Claude Code session for each step of a task by itself, so nobody has to keep a terminal open.
- **The menu bar app (optional):** a macOS app that shows the runner's state and edits its settings.
- **The helper:** a model reached through OpenRouter that explains a task, plan or question to the owner in the browser. It only returns text; it can change nothing.

It runs in two ways:
- **Locally** at `http://127.0.0.1:4317`, with no login.
- **Hosted (public mode)** on a server, with an owner password for the web app and OAuth for Claude.

### B2. Stack and code layout

Node 24, Express 5, SQLite through `node:sqlite`, React 19 with Vite, the MCP TypeScript SDK, zod 4. The menu bar app is a Swift package (Swift 6.2, macOS 14) with no dependencies. The runner is TypeScript that Node runs directly, with no dependency of its own.

| Path | Role |
|---|---|
| `server/domain/tasks.ts` | Every state change and its guards. Both the browser's REST API and the MCP server call it, so no rule can exist on one side only. |
| `server/domain/render.ts` | Builds every text Claude reads. The UI's previews call the same functions, so what the owner sees is byte for byte what Claude gets. |
| `server/domain/refs.ts` | The rule for `#12` task references, shared with the web app. |
| `server/mcp.ts` | The 16 MCP tools and the `work` prompt (`workPrompt()`). |
| `server/api.ts` | REST API for the web app. |
| `server/runnerApi.ts` | The five `/runner` routes. |
| `server/auth.ts` | Public mode: owner login and OAuth. |
| `server/push.ts`, `server/publicPost.ts` | Web Push notifications, built on Node's own crypto. |
| `server/problems.ts` | The Problems page. |
| `server/helper.ts`, `server/helperModels.ts` | The helper and its model list. |
| `server/db.ts` | The SQLite schema. |
| `web/src/` | The React UI. `pages/`: Inbox (Needs you), TaskList, TaskBoard, TaskDetail, TaskForm, Problems. |
| `web/public/` | Service worker, manifest and icons (installable app). |
| `plugin/` | The `pm` plugin for Claude Code. `plugin/commands/work.md` is `/pm:work`. |
| `runner/` | The runner (commands in `index.ts`). |
| `apps/macos/` | The menu bar app. `Sources/PlanDeskCore` holds the testable logic; `Sources/PlanDesk` is the menu and the settings window. |
| `tests/` | Node tests: domain rules, end-to-end flows over HTTP and MCP, and the runner against a stand-in CLI. |
| `README.md`, `docs/design.md` | User documentation and the detailed rules. |

### B3. Tasks and statuses

A task belongs to a **project** (one per git repository, named after the repository's root folder). It is an **issue** or a **feature** and has a title, a description in Markdown, and images (PNG, JPEG, GIF or WebP, at most 10 MB each).

| Status | Shown as | Meaning |
|---|---|---|
| `draft` | Draft / Queued | The owner's until sent. "Queued" means sent (released), so Claude can claim it. |
| `planning` | Claude is planning | Claude is writing or revising the plan. |
| `waiting_for_me` | Waiting for you | A plan revision waits for the owner's answers and decision. |
| `plan_accepted` | Plan accepted | Claude may start implementing. |
| `in_progress` | In progress | Claude implements the accepted plan. |
| `needs_review` | Needs review / Ready to test / Claude is checking | Claude handed the work back. "Ready to test" when it gave test steps; "Claude is checking" while the owner's check request is unanswered. |
| `done` | Done | The owner marked it done, or Claude did with the owner's permission. |
| `closed` | Closed | The owner dropped it ("won't do"). |

State machine:

```
(claude: create_task)                   ──▶ draft, marked "by Claude"
(claude: create_task + test_steps)      ──▶ needs_review, marked by Claude, tagged QA
draft ──(owner: send to Claude)──▶ draft·queued ──(claude: claim_task)──▶ planning
planning ──(claude: submit_plan)──▶ waiting_for_me
waiting_for_me ──(owner: request changes)──▶ planning
waiting_for_me ──(owner: accept, every question answered)──▶ plan_accepted
plan_accepted ──(claude: start_implementation)──▶ in_progress
in_progress ──(claude: submit_plan, a change of plan)──▶ waiting_for_me
in_progress ──(claude: submit_for_review)──▶ needs_review
in_progress ──(claude: submit_for_review, owner allowed it, no test steps, no unsent owner comment)──▶ done
needs_review ──(owner: mark done)──▶ done
needs_review ──(claude: finish_check ok, after the owner's "check, may mark done")──▶ done
needs_review ──(owner: request changes / send test results)──▶ planning
any status but done ──(owner: close)──▶ closed
done ──(owner: reopen)──▶ needs_review
closed ──(owner: reopen)──▶ the status it had when closed
```

### B4. Rules the app must enforce

- **Nothing is built before acceptance.** `start_implementation` is the only way to `in_progress`. It needs an accepted revision whose questions all have sent answers, and it is refused while the task is on hold or closed.
- **Visibility.** Claude sees a task once the owner has sent it (it stays visible after a claim) or if Claude filed it. The owner's own unsent drafts never reach Claude in any tool, including lists, `peek_tasks`, related tasks and hold replies (where Claude may see only the number and status of a draft the owner made a task wait for).
- **Claim.** Only released drafts can be claimed, by a single conditional update, so two sessions cannot both claim one task.
- **Plans.** `submit_plan` is refused while a plan waits for the owner, while the owner has a message Claude has not read, and, from revision 2 on, without a `changes` summary. Every submission is a new revision that needs acceptance again. Question numbers continue across revisions ("Q3" always means the same question).
- **Accept** is refused while any question of the open revision has no answer.
- **Editing.** Task text and images change only while the task is a draft. Answers and comments are drafts until a message carries them, then frozen.
- **Closed tasks.** Every Claude action that does work (`claim_task`, `submit_plan`, `start_implementation`, `report_progress`, `submit_for_review`) refuses a closed task, gives the owner's reason, and tells Claude to stop.
- **What gets sent.** Every reply (kinds: `revise`, `accept`, `review_changes`, `note`, `check`, `check_done`) is built from the owner's draft answers and comments. The preview returns the text and a hash; sending passes the hash back; the server rebuilds the text and refuses with HTTP 412 if it changed. Claude receives the stored text verbatim between `BEGIN MESSAGE FROM USER` and `END MESSAGE FROM USER`. Unsent drafts and helper conversations never reach Claude.
- **Messages while Claude works.** In `planning`, `plan_accepted` and `in_progress`, the owner can message Claude without changing the status. Claude cannot miss it: `submit_plan` and `submit_for_review` are refused while it is unread, `report_progress` returns it and marks it read, the `start_implementation` brief includes messages sent after acceptance, and an `in_progress` task with an unread message ranks first in `wait_for_activity`.

### B5. Features in detail

- **Drafts and sending.** Save as draft, or save and send to Claude. A quick-add line at the top of the list creates a draft from a title. "Add another after saving" keeps the form open with the same kind, priority and tags. An unsaved new task is kept in the browser per project and restored after a reload (screenshots excepted). **Send all N to Claude** sends every draft in the current view.
- **Plans and questions.** Claude's plan has revisions, a "What changed" summary and questions with options and a recommendation. "Use this" puts Claude's recommendation in the answer box; one button fills every open question with the recommendations. From revision 2, "Changes from revision N" shows a line-by-line diff of the plan.
- **Testing with a checklist.** With `submit_for_review` (or a test filed with `create_task` + `test_steps`), Claude gives steps, each with what to do and what to expect. The owner marks each **Works**, **Doesn't work** or **Skip**, with notes and screenshots (camera or photo library on a phone). Results save as drafts. **Send results to Claude** shows the exact message first and sends the task back to planning; an all-pass result with no comment is refused ("Everything passed…"). **Mark done** asks first if failed steps were never sent. Sending freezes the round; later rounds are added and earlier ones stay read-only.
- **Ask Claude to check.** With every step marked and none failed, the owner can send results to Claude without sending the task back. Claude answers **Looks right** or **Found a problem** with a note (`finish_check`), and may mark it done if the owner ticked that. While it checks, the task reads "Claude is checking" and does not count as needing the owner.
- **Claude may mark it done when it finishes.** A tick box in the Accept preview, changeable on the task page while `plan_accepted` or `in_progress`. With it, `submit_for_review` without test steps and without an unsent owner comment marks the task done.
- **Priority.** High, Normal or Low. Within each stage of work Claude takes higher priority first. It never changes the flow.
- **Hold.** "Not before" a date (UTC days) and/or "waits for" other tasks of the same project (at most 20, no cycles). A hold stops only the start of building: Claude still plans and the owner still reviews. It ends by itself when the day comes and every waited-for task is done; a closed waited-for task keeps blocking. `start_implementation` deletes the hold. Setting a hold is refused in `in_progress`, `needs_review`, `done` and `closed`.
- **Notes from Claude.** `add_note` on any visible task in any status, changing nothing else. Shown under the description; the row carries a "Note" mark until the owner opens the task. Notes cannot be edited or deleted and send no notification.
- **Tags.** Question, QA, Bug, Ops, Manual. Labels only; they never change what Claude may do.
- **Related tasks.** Computed, not stored: tasks this one mentions with `#N` in any of its texts, and tasks that mention it, in the same project. Mentions inside code, links and "PR #13" do not count.
- **Close and reopen.** Close any status except Done, with an optional reason Claude sees. Reopen a done task back to review (the auto-done permission and any unanswered check are dropped), or a closed task to the status it had.
- **Git context.** `start_implementation`, `report_progress` and `submit_for_review` take optional `branch`, `worktree_path`, `pr_url` (http or https, no credentials) and `commit_sha` (7 to 64 hex characters). Each call updates only the fields it passes. The task page links the pull request and the commit.
- **Whose turn, and is Claude there.** The home page **Needs you** lists every task waiting for the owner across projects. Projects show "Claude is connected" (a call in the last 3 minutes), "Claude's last call: 12 min ago", or after 30 minutes with tasks waiting, a hint to run `/pm:work` again. With a runner, lists show which Mac serves the project and "Running on <Mac>" on a task.

### B6. The web UI

A single-page React app with hash routes: `#/` (Needs you, or a welcome page with connection steps when there are no projects), `#/p/<project>` (List or Board), `#/p/<project>/new/<issue|feature>`, `#/t/<id>`, `#/t/<id>/edit`, `#/problems`.

- **Top bar:** app name, Needs you with a count, one link per project with its count, Problems with a red count of open errors, the Notify me switch, Sign out in public mode.
- **List:** groups Needs you, With Claude, Drafts, Done (latest 5, "Show all N"), Closed (folded). Search by title words or `#12` (also searches Done and Closed). Filters: kind, one tag, and the "area" (the label before the colon in a title). Keys: `c` new task, `/` search. Filters persist per project for the tab; Back returns to the same place.
- **Board:** columns Draft, Planning, Plan for you, In progress, Review, Done (latest 10), and Closed on request. Columns waiting for the owner are highlighted. Swipe sideways on a phone.
- **Task page:** the line that says what the task needs, tags, priority, hold, auto-done box; Description; Notes from Claude; What Claude did; Claude checked your results; Plan (revision tabs, What changed, questions); Test it; Progress from Claude; Related tasks; What Claude sees (the full text Claude gets); What the runner tells the agent (when a runner serves the project); Sent to Claude (every message and when Claude read it); the Reply panel. With a runner: **Run by** (Runner's default, a Mac account such as `claude` or `claude2`, or Me by hand), **Model** and **Effort**, and **Try again** on a step the runner gave up on.
- **Behaviour:** every reply button previews the exact text first. After a reply, the panel links the next task that needs the owner. An ⓘ beside each important button explains it. On a phone the main actions stay in a bottom bar. Screenshots open in an in-page viewer (Previous/Next, arrow keys, swipe, Actual size). Pages update live over a server-sent event stream; when it drops, typed text stays, the top bar says "Reconnecting…", and the stream is reopened every 5 seconds. The tab title holds the count of tasks that need the owner, and the icon gets an amber dot.
- **Helper links** in each section: Explain/Ask about the task, the plan, a question, the progress, the steps, and Claude's check. "Use as my answer" copies a suggestion into the answer box.

### B7. Claude's side: the MCP server

The 16 tools: `register_project`, `list_tasks`, `get_task`, `peek_tasks`, `create_task`, `tag_task`, `set_priority`, `add_note`, `set_hold`, `claim_task`, `submit_plan`, `start_implementation`, `report_progress`, `submit_for_review`, `finish_check`, `wait_for_activity`.

- `get_task` returns everything and marks the owner's messages read. `peek_tasks` is a read-only short view (at most 50 tasks) that marks nothing read and emits no change.
- `create_task` files a draft that waits for the owner to send it (Claude sees its own drafts, never the owner's). With `test_steps` it files a test that goes straight to Needs you.
- `set_hold` must state the whole hold (`not_before` and `waits_for`, both required) and its reply names what it removed.
- `wait_for_activity` returns the next work at once, or waits up to 110 seconds (default 100), because Claude Code cuts long silent calls. A change in the project wakes it. While a runner serves the project, it lists only tasks set to run by hand.
- `register_project` answers with the names of all tools, so a session connected before a new tool existed can ask the owner to reconnect.
- **The `work` prompt** (`workPrompt()` in `server/mcp.ts`) and `plugin/commands/work.md` must be identical (a test checks it). It tells Claude: register the project; loop on `wait_for_activity`; handle feedback, accepted plans and queued drafts in that order; never implement before `start_implementation`; never change a waiting plan; stop after about 25 idle minutes.
- **Standing server instructions** (13 rules) repeat the essentials: plan first, ask only what Claude cannot decide, never touch a waiting plan, report progress, pass git context, file new work with `create_task` and tags, use `set_priority` and `set_hold` only when asked, use `peek_tasks` to look, and (rule 13) a session the runner started works only on its one task and never calls `wait_for_activity`.
- **Order of work:** owner feedback and check requests, accepted plans to start, tasks in progress, unfinished plans, queued drafts; within each, higher priority first, then task number.

### B8. REST API for the web app

Under `/api`: `GET /config`, `GET /events` (server-sent events), `GET /projects`, `GET /projects/:name/tasks`, `GET /needs-you`; tasks: `POST /tasks`, `GET|PATCH|DELETE /tasks/:id`, `POST /tasks/:id/attachments`, `DELETE /attachments/:id`, `GET /attachments/:id/file`, `POST /tasks/:id/release`, `POST /tasks/release` (send all), `GET /tasks/:id/preview`, `POST /tasks/:id/send`, `PUT /questions/:id/answer`, `POST /tasks/:id/comments`, `PATCH /comments/:id`, `POST /comments/:id/images`, `PUT /test-steps/:id/result`, `POST /test-steps/:id/images`, `DELETE /reply-images/:id`, `GET /reply-images/:id/file`, `POST /tasks/:id/done`, `POST /tasks/:id/close`, `POST /tasks/:id/reopen`, `PUT /tasks/:id/tags`, `PUT /tasks/:id/priority`, `PUT /tasks/:id/hold`, `PUT /tasks/:id/auto-done`, `POST /tasks/:id/notes/seen`, `GET /tasks/:id/claude-view`, `PUT /tasks/:id/execution`, `GET /tasks/:id/runner-prompt`, `POST /tasks/:id/runtime/retry`; helper: `GET /helper/models`, `POST /tasks/:id/helper`; problems: `GET /problems`, `GET /problems/summary`, `POST /problems/:id/resolve`, `POST /problems/resolve-all`, `POST /problems/:id/reopen`, `POST /problems/:id/task`, `POST /problems/report`; push: `GET /push/key`, `POST /push/subscribe`, `POST /push/unsubscribe`. Outside `/api`: `/mcp`, `/runner/*`, `/healthz`, `/login`, `/logout`, `/oauth/approve` and the SDK's OAuth endpoints.

### B9. The runner (server side)

- **Routes** (`/runner`): `GET /events` (stream), `PUT /hello`, `GET /queue`, `PUT /tasks/:id/runtime`, `POST /problems`. They need an OAuth token with the scope `runner`. That scope is **never advertised** (not in `scopes_supported`); only the runner's `login` asks for it. A runner token is refused on `/mcp`, a session token on `/runner`, and neither opens `/api`. Before signing in, `login` checks that the server really has a runner side (a 401 with `WWW-Authenticate: Bearer` from `/runner/events`); otherwise it opens no browser and stores nothing.
- **Refresh grace:** a refresh token just exchanged stays usable for 60 seconds, or until the new token is first used, so one lost answer does not sign an unattended runner out. A second use is recorded on the Problems page.
- **Presence:** the runner says hello every 30 seconds (host, version, served projects and how each hands in, its accounts' health, what it runs). It counts as connected while the last hello is under 90 seconds old. A hello creates a served project that does not exist yet.
- **Ownership:** a task is the runner's when a connected runner serves its project, Run by is not "Me by hand", and it is a queued draft, or a runner has run it before, or the owner picked a runner account for it. A task a `/pm:work` session started stays by hand until the owner changes Run by. `wait_for_activity` leaves the runner's tasks out, so a terminal session and the runner never work on the same task. With two runners on one project, the one with the lower id gets its tasks.
- **Queue:** each item has a key naming the step (`claim`, `plan:<revisions>`, `msg:<message>`, `start:<revision>`, `build:<revision>`, `check:<message>`) and the exact prompt. A step counts as done when its key leaves the queue, never from what the CLI printed.
- **Prompt:** built in `render.ts`. The task page shows the owner the same bytes.
- **Run state:** `running`, `stopped`, `waiting` (for another task's pull request) or `gave_up`, with attempts and a reason. **Try again** works only on `gave_up`.

### B10. The runner (on the Mac)

Commands (`npm run runner -- <command>`): `run`, `login`, `add <path>`, `remove <project>`, `config`, `set <key> <value>` (also `--default` and `--json <patch>`), `doctor`, `install`, `uninstall`, `status [--json]`, `retry <task>`.

- **One run per step:** `claude -p` with the server's prompt, in a git worktree `~/.plandesk/worktrees/<project>/task-<id>` on a branch `pm/<id>-<title>` cut from the remote's default branch. The session id is kept per task (`--resume` after the first run).
- **Accounts (profiles):** `claude` and `claude2` (two Claude Code settings folders). When one hits its usage limit, the same session continues on the other.
- **Attempts:** 3 per step, 15 seconds apart, counted per task and step and stored on the server. After the third failure: `gave_up`, a Problem, and Try again on the task page. A run that could not start an agent (unreachable remote, failed worktree) uses no attempt and is retried after 5 minutes. A signed-out account, or one without the Plan desk connection, is set aside with a warning and retried later (backoff up to an hour). A run longer than `run_timeout_minutes` is stopped and counts as a failed attempt.
- **The gate:** a hook on `submit_for_review` attached to every run. It refuses the hand-in, with what to fix, unless: the worktree is on the task's own branch and everything is committed; after a fetch the branch contains the default branch's tip; the repository's `test_command` passes (skipped if none); and for pull-request delivery the pushed branch equals the local one and the call names the pull request. If it cannot check in time, it refuses.
- **Never:** the runner and its agents never merge a pull request (the run settings deny `gh pr merge`), and the runner never deletes a branch. A worktree is removed (never forced) only when the task is done or closed, nothing is uncommitted, and its pull request is merged or closed.
- **Permissions:** `permission_mode` defaults to `auto`. `bypassPermissions` is never a default, `set` refuses to choose it, and it is used only if the owner writes it in the file by hand.
- **Waiting for another task:** before building, the runner also asks GitHub (`gh pr view`) whether the waited-for task's pull request is merged.
- **One git operation at a time per repository** through a file lock with PID ownership and takeover after 10 minutes.
- **Settings file** `~/.plandesk/config.json`, re-read on every change; a broken file keeps the last good settings and `status` says what is wrong. Keys: `server` (default `http://127.0.0.1:4317`; a change makes the runner stop its agents and start over with the new server), `max_active_tasks` (default 2, 1 to 64), `default_profile` (default `claude`), `paused`, `run_timeout_minutes` (default 120), `drivers` (per account: `command`, `config_dir`, `permission_mode`, `mcp_server`, `strict_mcp`), `repos` (per project: `path`, `test_command`, `deliver` `pr` or `branch`, left out: the remote decides).
- **`set` rules:** a change is laid onto the settings in use and the file is written whole and atomically. Unknown keys, accounts or repositories are refused with what exists. `set` makes or removes no account and no repository. `remove <project>` is refused while the runner runs a step of that project.
- **Credentials** in `~/.plandesk/credentials.json`, mode 0600. The runner keeps the Mac awake while it runs. `install` writes a LaunchAgent that starts it at login.
- **`status.json`** is rewritten at least every 30 seconds for the menu bar app.

### B11. The menu bar app (macOS)

- **It never talks to Plan desk.** It reads `status.json`, edits only `paused` and `max_active_tasks` in `config.json` as a textual edit (every other line stays), and runs the runner's own commands for everything else.
- **Menu:** connection state (connected, reconnecting, sign-in needed), running tasks, how many wait, each account's health, the last problem; **Open Plan desk**, **Pause/Resume**, **Sign in…**, **Add repository…**, **Settings…** (⌘,), **Maximum tasks at once** (1 to 8), **Start at login** (`install`/`uninstall`), **Quit**. One notification only: "sign in again" when the runner's sign-in is lost.
- **Settings window:** General (server address, default account, tasks at once, longest run in minutes), Accounts (permission mode, "Only Plan desk's tools" = `strict_mcp`), Repositories (test command, hand-in method, Remove, Add repository…).
  - The form is a draft. **Save** sends one `set --json` with only what changed, so changes made elsewhere meanwhile survive. **Revert** reads the file again.
  - The runner checks every value; a refused value stays in the form under the runner's own sentence, which clears when the form is edited.
  - Closing the window, Quit, or ⌘Q with unsaved changes asks Save / Don't Save / Cancel.
  - Saving another server address while agents run asks first. Remove asks first and leaves the folder, branches and worktrees.
  - The runner's commands run one at a time for the menu and window together, but reading the settings (`config`) does not wait: the window opens during a sign-in. Changes wait meanwhile, and the window says why its buttons are grey. A reading that fails keeps the form; with nothing read yet, there is a **Try Again** button.
  - The window never offers `bypassPermissions`. An account that has it by hand shows it, keeps it through other saves, and loses the choice once another mode is saved.
  - `config` prints U+0085, U+2028 and U+2029 as escapes, because the app reads its output line by line.
  - Run By, Model and Effort stay in the web app.

### B12. Public mode, sign-in and security

- Needs a public URL and an owner password of 12+ characters. The web app and `/api` need a sign-in (HttpOnly session cookie, 30 days; 10 wrong passwords in 15 minutes lock it out). Only the public host (and localhost for health checks) is accepted; writes from another origin are refused (403). `/healthz` and the files a phone needs to install the app are open.
- `/mcp` needs an OAuth 2.1 access token: dynamic client registration and PKCE, the owner approves each new client with the password once. Access tokens last 1 hour, refresh tokens 90 days, codes 5 minutes. Tokens are stored as hashes.
- Locally: only 127.0.0.1, no login, other hosts and cross-origin writes refused.

### B13. Notifications

Web Push with Node's own crypto (RFC 8291 encryption, RFC 8292 sender signature), no library. **Notify me** per browser (the 20 newest are kept). A first test notification goes out at once. One new task is named and opens it; several are counted and open the home page. The owner's own moves and what was already waiting do not notify. Push endpoints must be `https` with a public host name, and the request goes only to addresses that resolve to public IPs (checked at connect time, no redirects, 10-second limit). Works on iPhone only as a Home Screen app. Without push, a computer still notifies while a tab is open.

### B14. Problems page

One row per kind of problem (grouped, with a count and when last seen), from the server, Claude's tool calls, the helper, sign-in, the browser and the runner. Errors add to the red count; warnings do not. **Resolve** hides a row until it happens again ("Came back"). **Make it a task** files a private draft tagged Bug. The page shows when Claude's last call reached the server. Passwords, tokens, cookies, request bodies and files are never stored; keys in messages are replaced by `[redacted]`. At most 500 rows; resolved ones are deleted after 30 days. Recording a problem never changes the answer anyone gets.

### B15. The helper

Calls a model through OpenRouter (default Claude Haiku 5.5, chosen per browser from a list). It sees the task as Claude sees it, including up to 8 screenshots of 4 MB. It returns text only: no tools, no write path, nothing sent to Claude. Each reply shows the model, tokens and cost. Cancel aborts the request. Without an API key the app works and the helper says what is missing.

### B16. Deploy

Every push to `main` runs a GitHub Actions workflow: typecheck, tests, build, then a container image is deployed to a VM shared with two other apps, behind their reverse proxy. Secrets are read on the host and handed to the container through tmpfs. The container runs with a read-only root, no capabilities and 384 MB. A container that does not become healthy is rolled back to the previous image. Pull requests run only the checks.

### B17. Data model

SQLite tables: `projects`, `tasks`, `attachments`, `revisions`, `questions`, `messages`, `answers`, `comments`, `progress`, `task_notes_seen`, `task_not_before`, `task_waits_for`, `task_git`, `tasks_by_claude`, `task_tags`, `task_priority`, `task_closed`, `task_closed_from`, `task_reopened`, `check_dropped`, `task_auto_done`, `test_steps`, `test_results`, `reply_images`, `check_answers`, `oauth_clients`, `oauth_codes`, `oauth_tokens`, `owner_sessions`, `problems`, `app_meta`, `push_subscriptions`, `task_execution_config`, `runners`, `task_runtime`, `oauth_refresh_grace`. The schema only uses `CREATE TABLE IF NOT EXISTS`.

### B18. Limits

Images 10 MB; 10 screenshots per step or comment; 8 inline images of 4 MB to Claude or the helper; 1 to 30 test steps per round; notes 5,000 characters; close reason 2,000; hold waits for at most 20 tasks; `peek_tasks` at most 50; JSON body 2 MB; helper 120-second timeout and 2,000 output tokens; browser problem reports 20 a minute.

---

## Part C. Out of scope (do not report as missing)

- More than one user; any roles or permissions model.
- Creating a project from the UI (a project comes from `register_project` or a runner's hello).
- Video attachments; comments tied to specific lines of a plan.
- Editing a task's text after Claude has claimed it (the owner comments instead).
- Integrations with issue trackers or design tools.
- Running tasks in the cloud, and agents other than Claude Code on the runner.
- A runner or menu bar app for Windows or Linux.
- The menu bar app talking to the server directly (deliberately avoided).
- Automatic merging by the runner or its agents (deliberately forbidden).

---

## Part D. Already known (say whether each is still present)

1. The settings window: choosing Settings… again on an open window drops what is typed during the half second it reads.
2. The settings window: a repository removed in a terminal while the window is open, then edited in the window, makes every Save fail until Revert, which drops what was typed.
3. The settings window's three questions (Remove, Move, Save changes) run a modal alert inside a task, so the app's main queue stands still while one is up.
4. The "Move to another Plan desk" question shows the address with trailing slashes.
5. The runner's `readStatus` does not check that `running` is an array; a status file without it makes `remove` end with a TypeError sentence.
6. The 60-second refresh grace applies to every refresh token, not only runner tokens (the owner has not decided whether to limit it).
7. `doctor` said "Nothing is wrong" while the default account was signed out of Claude.
8. `README.md`'s "Not in this version" line still lists "notes to Claude mid-implementation", which **Message Claude** now does.
9. The settings window, the menu's ⌘Q question and opening Settings… during a sign-in have been checked by tests and builds, but not yet by the owner on screen.

---

## Part E. What to send back

Use these headings, in this order. Keep each finding to a few lines.

1. **Access.** Whether you could read the repository and run commands; the commands you ran and their results (pass/fail counts).
2. **Verdict.** One paragraph: is the software complete and consistent with Part B?
3. **Missing or broken.** A table: feature (Part B section) | what is wrong | evidence (`file:line`, test name, or command output) | severity (critical / important / minor) | suggested fix.
4. **Built, but different from the description.** Same table. Say which side looks right: the code or the description.
5. **Behaviour without a test.** Rules from B4, B9, B10 and B11 that no test covers, with the test you would add (its name and what it asserts).
6. **Documentation out of date.** Places where `README.md` or `docs/design.md` disagree with the code.
7. **Part D.** For each known item: still present, fixed, or not verified.
8. **Workflow and UX improvements.** The ten changes with the most effect for the owner, ranked. For each: the moment it hurts (what the owner is doing), the proposal, and rough effort (small / medium / large). Prefer concrete changes to screens, texts and flows over general advice. Think especially about: the first-time setup, knowing what to do next, reviewing a plan, testing on a phone, following the runner's work, and recovering when something fails.
9. **Questions for the owner.** Decisions only the owner can make, if any.

Do not pad the answer. If a section has nothing, write "None found."
