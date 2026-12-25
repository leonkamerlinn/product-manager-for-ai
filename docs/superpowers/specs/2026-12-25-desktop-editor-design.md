# The desktop editor (design)

Phase 2 of `docs/promt.md`, Release 1. The owner approved this design on 25 Dec 2026. It replaces the Swift menu bar app (`apps/macos`) with a new Mac app where the owner chats with agents, reads and accepts plans, sees and fixes the code, and runs it. Releases 2 to 5 (Senior Orchestrator and other agents, split tasks, bake-off and roundtable, cloud workers) each get their own design.

## Why

The Swift app watches the runner and changes its settings. It cannot open a file, talk to an agent or accept a plan, so the owner still needs Cursor, a terminal and the browser. Phase 2 needs a place to direct several agents and judge their work. That place is this app.

## Decided with the owner (25 Dec 2026)

- An agent workspace with a real code editor in it. Not a VS Code clone.
- The first version has all four: agent chat, tasks and plans, hand editing, terminal and app preview.
- Only the desktop app is redesigned. The server, the tasks and the runner stay and are extended. The web app stays for the phone.
- A chat edits right away, in its own copy of the code, and the owner keeps or discards the result. A task that runs unattended still needs an accepted plan.
- Electron. The conversation is in the middle; tasks and chats on the left; changes, files, terminal and preview on the right.
- Agents to support by Release 2: claude, claude2, Antigravity/Gemini, Codex, Cursor.

Two lines of `docs/promt.md` change with this: "no duplicate task list or chat" in the Mac app, and rule 1 for chats the owner is present in.

## Goals

- One app that is open all day instead of Cursor, a terminal and the browser.
- Agents keep running when the window is closed.
- The promises stay: the owner sees what agents are told, nothing unattended is built before a plan is accepted, and no agent merges or pushes to main.

## Non-goals (Release 1)

- AI autocomplete while typing, project-wide go to definition, a debugger, extensions.
- Agents other than Claude (Release 2).
- The Problems page, tags and holds: they open in the browser.
- Installing the app on another Mac, automatic updates, notarization.

## Anti-goals

- An agent must not gain a way to accept a plan, push to main or merge through anything built here.
- The web app must not change for the owner.
- Electron must not reach the server's image, its install or its deploy.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **Electron with VS Code's editor component (Monaco) and xterm.js** | More memory than a native app. The editor, diff and terminal are ready-made, and it shares TypeScript with the runner and the web app | **Chosen by the owner** |
| A native Swift app | Light, but Swift's editor, diff and terminal components are less mature, so the first usable version comes much later | Rejected |
| Building on VS Code's source | A complete editor at once, and a very large project to keep merging updates from | Rejected |

Where agents run was the builder's call: **in the runner**, not in the app. A runner that starts stops every agent on record (`runner/loop.ts`), so two processes cannot share `~/.plandesk`; and chats must go on when the window closes.

## What the spikes showed (25 Dec 2026)

Claude Code 2.1.358, Electron 45.8.2, Monaco 0.58.0, node-pty 1.1.0; a scratch repository and a throwaway local Plan desk with sign-in. Nothing was kept.

| Question | Result |
|---|---|
| Does one `claude -p --input-format stream-json --output-format stream-json --include-partial-messages` process take several turns? | **Yes.** A `system/init` event comes before each turn, not once |
| Can the app answer permission questions? | **Yes**, with `--permission-prompt-tool stdio`: a `control_request` of subtype `can_use_tool` comes on standard output, and a `control_response` with `behavior: allow` (and `updatedInput`) or `deny` (and `message`) goes back. A refusal reached Claude in the owner's words |
| Can a turn be stopped? | **Yes**, at once: a `control_request` of subtype `interrupt`. The turn ends with a `result` of subtype `error_during_execution` and `is_error: true`, which is not a failure. The session goes on |
| Does `--resume` continue it in a new process? | **Yes** |
| What does an open chat cost? | **765 MB** in 7 processes with all of the account's tool servers; **176 MB** in 1 process with none |
| Does an `app://` page work with `/api` forwarded by the main process? | **Yes**: GET, POST and the live event stream. The Origin header is dropped, the server's own checks pass, and the page cannot read the cookie |
| Does the sign-in survive a restart of the app? | **Yes** |
| Do Monaco's diff and node-pty run in Electron 45 without compiling? | **Yes**, after making node-pty's `spawn-helper` executable (npm leaves it without the permission) |
| What does the window cost? | About **540 MB** with a diff open, shared memory counted in each process |

What the design takes from them:

- The message format of standard input is not documented by Anthropic. It lives in **one file**, tested against recorded lines. When the first `initialize` gets no answer, the chat says that this version of Claude Code is not supported.
- **Chats load Plan desk's tool server and the ones chosen for the account, nothing else.** An account with no choice gets Plan desk's only (a task's run keeps today's rule).
- A chat that says nothing for 5 minutes has its process ended, and is resumed at the next message.
- The app only starts the installed, unmodified Claude Code with the owner's own sign-in, as the runner already does. It never reads or keeps those credentials. Anthropic's pages do not say in so many words how a personal, unshared app is treated, and they forbid offering claude.ai sign-in to others: the app stays the owner's own.

## Design

```
 Desktop app (apps/desktop)
   window: React + Monaco + xterm.js        (no Node, sandboxed)
   main process: sign-in, /api, files, search, terminals, preview, git buttons
      |  the owner's cookie                 | ~/.plandesk/runner.sock
      v                                     v
 Plan desk server (as today)  <-------  Runner (as today + chats + local API)
```

### The runner's local API (`runner/local/`)

- HTTP on a Unix socket, `~/.plandesk/runner.sock`, mode 0600, in a folder only the owner can open. A socket left by a dead runner is replaced; a live one means a second runner, which refuses to start, as today.
- `GET /state`, `GET /events` (a stream), chats (`POST /chats`, and `messages`, `stop`, `answer`, `undo`, `keep`, `discard`, `close` on one), `POST /runs/:task/stop`, `POST /sync`, `GET` and `PATCH /settings` (through `settings.ts`, so there is one set of rules).
- **It has no call that accepts a plan, pushes, opens a pull request or merges.** An agent runs as the same Mac user and could reach the socket. Those four are the app's own buttons.
- A run the owner stops is recorded as stopped by them. It is not a failed attempt, and the task waits until they start it again.

### Chats (`runner/chat/`)

- A chat has a project, an account, a model, an effort and a title (from its first message). It lives in `~/.plandesk/chats/<id>/`: `chat.json` (what it is) and `feed.jsonl` (the runner's feed format, with the owner's messages added). Text still being written goes over the stream only, never to the file.
- **Its own copy:** worktree `worktrees/<project>/chat-<id>`, branch `pm/chat-<id>-<slug>`, from the default branch after a fetch. Tidy-up only touches folders named `task-<n>`.
- **The guard** (`guard.ts`) applies as it does to a task: only the chat's own branch may be pushed, and `gh pr merge` is refused.
- **Undo:** before each message the runner writes the copy's files as a commit under `refs/plandesk/chat-<id>/<n>`, through an index of its own, so neither the branch nor the staging area moves. Undo puts the files back and tells the agent at the next message.
- **Keep** commits the chosen files to the chat's branch. **Discard** puts the chosen files back to the last commit; discarding everything is a snapshot too, so it can be undone.
- A runner that restarts marks a chat that was answering as stopped. Its next message resumes the session.
- Usage limits are shared with tasks: a chat says when its account is at its limit and offers the other one.

### New repository settings

All optional: `setup_command` (run once in a new copy, such as `npm ci`), `dev_command` (starts the app for the preview), `copy_files` (files git ignores, such as `.env`, copied into a new copy; none unless listed, because agents can read them there).

### The app (`apps/desktop/`)

- **Its own `package.json`**, outside the root's install, tests, image and deploy. A separate CI job checks it and never holds up a deploy.
- **Sign-in:** the server's login page in a window of its own, kept in the app's own cookie store, encrypted with the Keychain (`EnableCookieEncryption` fuse).
- **The page** is `app://plandesk`. Its main process answers `/api/*` by asking the server with the cookie and without an Origin. A 401 opens the sign-in window.
- **Safety:** context isolation, sandbox, no Node in the page, a typed bridge with named calls only, a content security policy; the `RunAsNode` and `NODE_OPTIONS` fuses off; links open in the browser; the preview is a separate view with its own cookie store and no bridge.
- **Files:** the main process reads and writes only inside the folder of a served repository or of one of its copies, symbolic links resolved first. A save carries what the file was when it was opened; when it has changed since, nothing is written and the owner sees both versions.
- **Buttons with the owner's rights:** Open pull request (push the chat's branch, `gh pr create`), and Merge into main for a repository without a remote (only when its checkout is clean and the merge has no conflict).
- **Shared with the web app:** `api.ts`, `PlanDiff`, `Markdown`, `QuestionCard`, `TestChecklist`. For that `go` and `href` move out of `App.tsx`, and what happens on a 401 becomes replaceable.
- **Menu bar:** the Swift app's whole menu. Closing the window leaves the app in the menu bar.
- **Low disk:** under 5 GB free, a new chat asks first.

### Switch-over

Both apps can run side by side. `apps/macos` is removed only when the owner says the new app replaces it.

## What is tested

- **Node (`npm test`):** the chat driver on recorded lines; chats through the stand-in CLI: several turns, a question allowed and refused, stop, undo, keep, discard, a restart in the middle, a usage limit; the guard in a chat; the socket's permissions and unknown calls; a stopped run is not a failed attempt; the new settings.
- **The app:** the forwarded `/api` (no cookie in the page, no Origin sent), which files may be opened, a save over a changed file. Playwright drives the real app against a local Plan desk and the stand-in CLI.
- **By hand:** one chat and one task from plan to pull request, with a real account on a scratch repository. Then the owner's own list.

## Decided by the builder

- Agents run in the runner; HTTP on a Unix socket; the CLI's own message format, not the Agent SDK (which brings a second copy of Claude Code).
- 5 minutes until a quiet chat's process ends; 5 GB for the disk warning.
- Keep is a commit on the chat's branch; nothing reaches main without a button the owner presses.
