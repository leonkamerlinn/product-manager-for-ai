# Plan desk

[![CI and deploy](https://github.com/leonkamerlinn/product-manager-for-ai/actions/workflows/deploy.yml/badge.svg)](https://github.com/leonkamerlinn/product-manager-for-ai/actions/workflows/deploy.yml)

A small app for planning software work with Claude. You write issues and features (with screenshots). Claude connects over MCP, writes a plan with questions, and waits. You answer, comment and accept in the browser. Claude only implements after you accept.

It runs two ways:
- **Hosted** at **https://pm-34-7-55-228.sslip.io**. Every push to `main` deploys there. You sign in with the owner password; Claude connects with OAuth, as a claude.ai connector or from the Claude Code CLI.
- **Locally** at `http://127.0.0.1:4317`, with no login.

## How Claude connects

Claude needs two things, and they do different jobs:

| | What it is | Set up | What Claude gets |
|---|---|---|---|
| **Connection** | The MCP link to the app: a claude.ai connector, or the `pm` server added to Claude Code | Once, see [Use the hosted app](#use-the-hosted-app) or [Run it locally](#run-it-locally) | The tools: `register_project`, `list_tasks`, `submit_plan` and the rest |
| **`pm` plugin** | A Claude Code add-on with one command, `/pm:work` | Once per Claude Code settings folder, see [Start working](#start-working) | The instructions for the work loop: which tool to call next, and never to build before you accept |
| **Runner** (optional) | A program on your Mac that starts Claude Code for each step of a task by itself | Once per Mac, see [Runner](#runner) | No new tools. The sessions it starts use the connection that Mac's Claude Code already has, and the instructions for one step come from the app |

The connection is required: without it Claude can't read or change a task. The plugin is a shortcut. It has no tools and never contacts the app; it only tells Claude what to do with the connection's tools. The runner takes the place of the open terminal: with one, nobody has to run `/pm:work` and keep it going.

```
/pm:work → the plugin adds the instructions → Claude calls the tools → connection → Plan desk
```

Why a plugin: the server offers the same instructions itself, as an MCP prompt named `work`. But Claude Code names an MCP prompt after the connection, not the app. Through a claude.ai connector named "Project Manager for AI", the prompt is `/mcp__claude_ai_Project_Manager_for_AI__work`, and `/pm:work` is an unknown command. The plugin is named `pm`, so it gives `/pm:work` whatever the connection is called.

## Use the hosted app

1. Get the owner password:
   ```sh
   gcloud secrets versions access latest --secret pm-owner-password --project project-57147346-010b-465c-a23
   ```
2. Open https://pm-34-7-55-228.sslip.io and sign in.
3. Connect Claude, once per client. The first time, a page asks for the owner password to approve that client.
   - **claude.ai connector:** Settings → Connectors → Add custom connector, URL `https://pm-34-7-55-228.sslip.io/mcp`, then Connect. Enable the connector in a session to use its tools. It works in claude.ai, Claude Code on the web, and the Claude Code CLI when the CLI is signed in to the same claude.ai account (`claude mcp list` shows it as `claude.ai <connector name>`).
   - **`pm` server, Claude Code CLI only:** use this instead of the connector, not as well; with both, Claude gets every tool twice.
     ```sh
     claude mcp add --transport http --scope user pm https://pm-34-7-55-228.sslip.io/mcp
     ```
     Then run `/mcp`, pick `pm` and choose Authenticate.
4. Install the `pm` plugin and run `/pm:work`: see [Start working](#start-working).

## Run it locally

Needs Node 24+.

```sh
npm install
npm start            # builds the UI and serves http://127.0.0.1:4317
```

For UI work, `npm run dev` serves the same port with hot reload. The helper needs `OPENROUTER_API_KEY` in the environment (see [Helper](#helper)).

Data lives in `data/` (SQLite database and uploaded images). Delete that folder to start fresh. Locally, the server only listens on 127.0.0.1, refuses other hosts and cross-site requests, and has no login.

Connect Claude Code once:

```sh
claude mcp add --transport http --scope user pm http://127.0.0.1:4317/mcp
```

The name `pm` can point at only one server per scope. To switch between the hosted and the local app, run `claude mcp remove --scope user pm` and add the other URL.

## Start working

You need a [connection](#how-claude-connects) first. Then:

### 1. Install the `pm` plugin

In Claude Code, once:

```
/plugin install pm --marketplace leonkamerlinn/product-manager-for-ai
```

- The repository is private, so git needs access to it. From a local clone, pass its path to `--marketplace` instead.
- Plugins are installed per Claude Code settings folder. If you switch folders with `CLAUDE_CONFIG_DIR` (e.g. `~/.claude` and `~/.claude-2`), install it in each.
- The repository is the plugin's marketplace, named `plan-desk`. To get a newer version: `/plugin marketplace update plan-desk`, then `/plugin update pm@plan-desk`, then restart Claude Code.

### 2. Run `/pm:work`

Open Claude Code in any repository and run:

```
/pm:work
```

Claude registers the repository as a project (named after the git root folder). Then it keeps going through the tasks for that project:

1. Addresses your feedback on its plans.
2. Starts plans you accepted.
3. Plans newly queued tasks while others wait for you.
4. Waits.

After about 25 idle minutes it stops. Run `/pm:work` again to resume.

### Without the plugin

Run the server's own `work` prompt; it sends the same text. Its name comes from the connection: `/mcp__pm__work` for the `pm` server, and `/mcp__claude_ai_<connector name>__work` for a claude.ai connector, with spaces and dots turned into underscores (for example `/mcp__claude_ai_Project_Manager_for_AI__work`). Or ask Claude in plain words to work through the Plan desk tasks for the repository.

## Runner

The runner does on a Mac what you otherwise do with `/pm:work` in a terminal. When a task needs Claude, it starts Claude Code for that one step, in a git worktree made for the task: a queued draft gets planned, an accepted plan gets built, your feedback gets read, with nobody at the Mac. It is optional. Without one, everything works as the rest of this page says.

The rules stay where they were:
- **Nothing is built before you accept.** The sessions the runner starts work through the same MCP tools, and every guard applies to them unchanged.
- **You see the exact text.** The task page shows what the runner gives the agent, under **What the runner tells the agent**. The runner adds nothing to it.
- **The runner can't decide for you.** Its own sign-in reads the work queue and reports what runs. It can't answer questions, accept plans or mark tasks done.
- **You merge.** The runner and its agents never merge a pull request, and the runner never deletes a branch. An agent commits and hands in; the runner itself pushes the task's branch and opens the pull request, and nothing else. The agent is told so, and the runner guards every run: a push to the task's repository is refused, and so is every `gh` command that writes to GitHub. This stops the ordinary ways, including by mistake; an agent set on getting around it could. Branch protection on GitHub does not help here: a command on your Mac has your own login, which can bypass it.

### Set it up

On the Mac that does the work. It needs Node 24+, git, this repository (`npm install`), and Claude Code signed in, with the [connection](#how-claude-connects) added under the name `pm`. For pull requests it also needs the GitHub CLI, signed in (`gh auth login`).

1. **Hosted app only: say where Plan desk is, then sign in.** Put the address in `~/.plandesk/config.json`:
   ```json
   { "server": "https://pm-34-7-55-228.sslip.io" }
   ```
   ```sh
   npm run runner -- login
   ```
   A browser opens; approve the runner with the owner password. The sign-in is kept in `~/.plandesk/credentials.json`, which only your user can read. A local Plan desk (`http://127.0.0.1:4317`, the default) needs neither.
2. **Add each repository** the runner works in:
   ```sh
   npm run runner -- add ~/code/shop
   ```
   The project is named after the repository's root folder, as with `/pm:work`. The command says how the project hands in its work: as a pull request when the repository has a GitHub remote, otherwise on a branch that stays on the Mac.
3. **Check the Mac:**
   ```sh
   npm run runner -- doctor
   ```
   It checks each Claude account's CLI, the name of the Plan desk connection, git, the repositories and `gh`, and marks what is wrong with `no`.
4. **Try it:** `npm run runner -- run` runs in the foreground until Ctrl+C. Send a draft to Claude and watch it get planned. `npm run runner -- status` says what the runner is doing.
5. **Keep it running:** see [Start at login](#start-at-login).

### What it does with a task

- **Which tasks are the runner's.** In a project a runner serves: every queued draft, every task a runner has run before, and every task you set **Run by** on. A task that a `/pm:work` session already started stays by hand until you set **Run by** to an account. The runner then goes on from the branch on record when the repository has it; uncommitted work in another checkout isn't carried over.
- **Run by, Model, Effort** are on the task page, under the title, once a runner has served the project. **Run by** is **Runner's default**, one of the Claude accounts on the Mac (`claude`, `claude2`), or **Me by hand**, which keeps the runner away from the task.
- **`/pm:work` and the runner don't collide.** A `/pm:work` session in a project with a connected runner is given only the tasks set to run by hand.
- **Where it shows.** The list, the board and the task page say **A runner on mac-mini serves this project (1 of 2 running)**, and a task an agent works on carries **Running on mac-mini**. A runner that stops saying hello reads as **was last seen 12 min ago** after 90 seconds.
- **One step, one run.** Claiming and planning, reading your feedback, starting an accepted plan, building it, [reviewing](#the-review) and fixing it, and answering a check are each a run. Whether the step got done is read from Plan desk, never from what the CLI printed.
- **When a run fails**, the runner tries the step again after 15 seconds: 3 attempts in all. Then it gives up: the task page shows the last error with **Try again** (or `npm run runner -- retry 12`), and the Problems page has a row from **Runner**. A run longer than `run_timeout_minutes` is stopped and counts as a failed attempt.
- **What is not the task's fault uses no attempt.** A run that could not start (the repository's remote can't be reached, say) is tried again five minutes later. A profile that is signed out of Claude, or has no working `pm` connection, is set aside: nothing more is started with it. A signed-out profile is tried again every five minutes; one without its connection after five minutes, then ten, twenty, and so on up to an hour apart, because each of those tries is a run you pay for. Saving the config file makes the runner try at once. The task page, `status` and the Problems page say why, with the command to put it right; the runner goes on by itself once it is.
- **A task that waits for another** (**Waits for tasks** in its hold) starts building only once the other task's pull request is merged. Until then the task page says what it waits for. A pull request that was closed, or that GitHub can't be asked about, keeps it waiting.

Each task gets one worktree, `~/.plandesk/worktrees/<project>/task-<id>`, on a branch `pm/<id>-<title>` cut from the remote's default branch. The runner removes the folder when the task is done or closed, nothing in it is uncommitted, and its pull request is merged or closed. The branch stays.

### Handing in

To hand in a build, the agent commits and calls `submit_for_review`. The runner attaches a check to that call, and the call is refused, with what to fix, until all of this holds:

1. the worktree is on the task's own branch, and everything is committed;
2. after a fetch, the branch contains the tip of the default branch;
3. the repository's `test_command` passes (skipped when none is set).

What the tests leave behind in the task's copy (a report, a file they rewrite) is no part of the work: it is put aside under `refs/plandesk/tests/` and nobody is asked to commit it.

The agent fixes what the check names (a rebase, a failing test) in the same session and calls again. When the call went through, the runner looks at the commit once more by itself, so nothing depends on the agent's word. Then comes [the review](#the-review), and after it the runner pushes that one commit to the task's branch and opens the pull request, or updates the one there is. With branch delivery nothing is pushed. Only then is the task yours to test.

- **The pull request says** what was done, the test steps, and whether the work was reviewed. It does not say what the reviewer found, and has no link to Plan desk: a repository can be public.
- **The default branch moved on meanwhile?** The runner brings the branch up to date and runs the tests again. When the two do not fit together, the builder puts that right.
- **It could not be pushed?** After three tries you get the task all the same, with the reason and **Try again** on its page. If you rebase its copy yourself, finish that first: a rebase that you are in the middle of is left alone, and the page says so.
- **The runner's push runs no hook of the repository**, such as a `pre-push`. It pushes to the one address `origin` has; with two, or with one for fetching and another for pushing, it leaves that to you and says so.

### The review

When a build is finished and its tests pass, another Claude reads it before you hear of it: the Senior Orchestrator, in a new session, with the plan you accepted, your answers and the change itself. It looks for departures from the plan, bugs, tests that are missing or were weakened, and changes nobody asked for. It cannot edit, and what it may have changed in the task's copy is put back.

- **Passed:** the work comes to you, with **Reviewed by** and a note when there is something you should know.
- **Sent back:** the builder gets the problems and fixes them in the session it built in. You hear nothing yet. Then it is reviewed again.
- **Sent back twice:** the Senior Orchestrator finishes it itself, and you read **Not independently checked: Claude finished this itself**, with what was left. A task with such a mark, or with **Not reviewed**, always comes to you, also when you let Claude mark it done.
- **Building and review** on the task page has a line for each: who built, who reviewed, what was sent back, what it waits for. The lists say it in a word: Building, In review, Being fixed, Being finished.
- **You don't want to wait?** **Show it to me now** gives you the finished build at once, marked **Not reviewed**. **Review** beside **Run by** switches it off for one task, or names the account that does it.
- **No review could be had?** After three tries the task comes to you with the reason. When a review has not started an hour after it could, a notification says so and why.
- A verdict is about one commit. Write to Claude, or commit something to the branch, and the new state is checked and reviewed again.
- The usual account, `opus` and `high` do it unless you choose otherwise: `orchestrator` in the [settings](#settings), or **Senior Orchestrator** in the desktop app's Settings. It costs one more run for each build.

### Antigravity builds

Google's Antigravity can write the code for a plan that Claude made and you accepted, so your Claude accounts last longer. It is off until you switch it on: **Antigravity** in the desktop app's Settings, or `npm run runner -- set antigravity.on true`. Its command `agy` has to be installed and signed in (`agy login`).

- **It only builds.** Plans, reviews, answers to your messages about a plan, and finishing what went wrong stay with Claude. So another agent than the builder looks at the work, as always.
- **Who builds what:** with a plan Claude says whom it suggests, and why. You read that above **Accept plan**, and change it there or later with **Built by** on the task page. Antigravity gets bounded work that follows what is there; core rules, security, money, data schemas, new dependencies and difficult bugs stay with Claude.
- **What it can do:** change files in the task's folder, and run commands there. Its commands have no network, and it has none of your tool servers and no Git. It cannot install anything, so the project's `setup_command` runs before it, once for each copy and again when a lock file changed. The runner commits its work, runs the tests and hands it in. It can still search the web: there is no switch for that, and what it searches for goes to Google, as everything it reads does.
- **When it cannot finish** (it says so, it fails three times, or the check refuses its work three times), Claude finishes the task from what is there, and the page says why.
- **At its usage limit it waits**, and the page says until when, with **Let Claude build it** beside it. It never moves to Claude by itself.
- **Not for Antigravity:** a task that has to change `.agents`, `.gemini`, `.claude` or `.mcp.json`. Agents start programs from there, outside of a sandbox, so those are closed to it, and Claude does such a task.
- **What the sandbox does not cover:** the project's tests run outside of it, with your rights on this Mac, and Antigravity may have written some of them. That is so for Claude's builds as well.

### Watching a run

The menu bar app's **Agents** window (**Agents…** in its menu, or a running task in the menu) shows the runner's agents at work, on this Mac: what each one thinks (Claude Code's summaries), says, reads, edits and runs, with whole outputs and diffs, and the task's branch, worktree, commits and changed files.

- The runner writes it beside each run's log: `~/.plandesk/logs/task-<id>/<run>.feed.jsonl` (one line per entry) and `git.json` (the task's git state). Nothing of it goes to Plan desk.
- What a secret file holds (`.env`, keys, credentials) is never written there; everything else is shown in full, each text up to 512,000 characters.
- It shows runs the runner starts. A task built by hand with `/pm:work` has no feed.

### Two Claude accounts

A profile is one Claude Code settings folder on the Mac. Two come ready: `claude` (the CLI's own folder) and `claude2` (`~/.claude-2`). When one account reaches its usage limit, the runner goes on with the same session on the other, and a run cut short by a limit doesn't count as a failed attempt. With both at their limit it waits, and `status` says until when. Each profile needs its own sign-in to Claude and its own `pm` connection.

### Settings

`~/.plandesk/config.json`. The runner reads it again whenever it changes. A file it can't read keeps the last good settings in use, and `status` says what is wrong. After the first `add` or `set`, the file lists every setting.

| Key | Default | Meaning |
|---|---|---|
| `server` | `http://127.0.0.1:4317` | Where Plan desk is. A running runner follows a change: it stops what it runs, says goodbye to the Plan desk it leaves, and starts over with the new one |
| `max_active_tasks` | `2` | How many agents run at once, 1 to 64 |
| `default_profile` | `claude` | The account for a task set to **Runner's default** |
| `paused` | `false` | `true` starts nothing new; what runs goes on |
| `run_timeout_minutes` | `120` | The longest one run may take |
| `orchestrator` | on | Who [reviews](#the-review) finished builds: `review` (`true`), `profile` (left out: `default_profile`), `model` (`opus`), `effort` (`high`) |
| `antigravity` | off | Whether [Antigravity builds](#antigravity-builds): `on` (`false`), `command` (`agy`), `model` (left out: the one set in Antigravity) |
| `drivers` | `claude`, `claude2` | By profile name: `command` (`claude`), `config_dir` (the profile's settings folder; leave it out for the CLI's own), `permission_mode` (`auto`), `mcp_server` (`pm`, the name of the Plan desk connection in that profile), `mcp_servers` (left out: every tool server the profile has; a list: Plan desk's plus those; `[]`: Plan desk's only), `strict_mcp` (`false`) |
| `repos` | none | By project name: `path`, `test_command` (for example `"npm test"`), `deliver` (`"pr"` or `"branch"`; left out, the remote decides), `setup_command` (runs once in each new copy of a chat, and before Antigravity builds, for example `"npm ci"`), and for the desktop app `dev_command` (the preview runs it, for example `"npm run dev"`), `dev_address` (its page, for example `"http://localhost:3000"`; left out, the first address on this Mac that the command prints) and `copy_files` (files git does not have that a new copy gets, for example `".env"`; none unless you name them) |

Change a setting without opening the file:

```sh
npm run runner -- config                                    # the settings in use, as JSON
npm run runner -- set default_profile claude2
npm run runner -- set repos.shop.test_command "npm test"
npm run runner -- set repos.shop.test_command --default     # back to the default; an optional value is taken out
npm run runner -- set --json '{"server":"https://desk.example","repos":{"shop":{"deliver":null}}}'
npm run runner -- set orchestrator.review false             # finished builds come to you without a review
npm run runner -- remove shop                               # stop serving a repository
```

Projects and GitHub, for which `gh` has to be signed in (`gh auth login`). The desktop app has a button for each:

```sh
npm run runner -- github --repositories                     # who is signed in, and the repositories there, as JSON
npm run runner -- clone someone/shop ~/code/shop            # clone it into that folder and serve it
npm run runner -- locate shop ~/work/shop                   # its folder was moved: this is where it is now
npm run runner -- publish shop --look                       # what publishing would send; changes nothing
```

- **`config`** prints what the file says, with the default for everything it leaves out, and for each repository what its remote decides about the hand-in (`remote_delivers`). It writes nothing.
- **`set`** takes a key as the table names it: `server`, `drivers.claude2.permission_mode`, `repos.shop.deliver`. The field is what follows the last dot, so a project name may have dots of its own. `--default` puts a setting back to its default. `--json` takes a JSON merge patch: several settings in one write, with `null` for "back to the default".
- **A change is laid onto the settings in use**, and the file is then written whole. Changing one field of `claude2` keeps its `config_dir`, also when the file never named that account.
- **What `set` refuses:** a key that is not a setting, and an account or a repository that is not in the config (it says which there are). It makes no account and no repository, and takes none out: a repository comes with `add` and goes with `remove`, its `path` is changed by removing and adding it, and a third account is written in the file by hand. It never chooses `bypassPermissions`. A refused change writes nothing, and so does one that changes nothing.
- **`new <path> [--description <file>]`** makes a new project in a new or empty folder: a git repository on `main` with a `README.md` (the name and the description) and a `PROMPT.md` (the description as given) in its first commit, then serves it as `add` does. The folder's name is the project's name: letters, digits, dots, dashes or underscores. The menu bar app's **New project…** runs it.
- **`names --description <file>`** asks the default account's Claude (Haiku, no tools, no tool servers, nothing kept) for five names for a new project from its description, and prints them as JSON. It takes a few seconds and a little of that account's usage.
- **`remove <project>`** takes the repository out of the config, so the runner starts nothing more for it. Its folder, its branches and its worktrees stay as they are. It is refused while the runner runs a step of that project: remove it when the step is over.
- **`permission_mode`.** A run has nobody to ask, so anything that would prompt is denied. The default is `auto`, Claude Code's own classifier. The runner never chooses `bypassPermissions`; it is used only if you write it in the file: `set` refuses to choose it.
- **Tool servers (`mcp_servers`).** A run loads every MCP server its profile has: on the Mac this was written on, 11 servers, about 13,000 tokens on every turn. List the ones a run may load (`set drivers.claude.mcp_servers "playwright"`, or in the window): the run then gets Plan desk's own and those (Plan desk and Playwright: 67 tools), through Claude Code's own `allowedMcpServers` setting. `[]` (`set drivers.claude.mcp_servers ""`) is Plan desk's only. Left out, the default, an agent has what your own sessions have. `config` prints `servers_seen`: every server the runner has seen each account's runs load.
- **`strict_mcp`.** With `"strict_mcp": true` the CLI starts with only Plan desk's server, by its address, and still uses the profile's stored sign-in. The window's "Plan desk only" is this switch; its other choices turn it off. A list (`mcp_servers`) is matched by server name, so "Plan desk only" is the stricter of the two.
- **`PLANDESK_HOME`** moves the whole folder somewhere else.

The folder also holds `status.json` (what the runner does now, rewritten at least every 30 seconds and removed on a clean stop), `logs/` (`runner.log`, and each run's output untouched under `task-<id>/`), `worktrees/` and `locks/`.

### Start at login

```sh
npm run runner -- install      # start now, and at every login
npm run runner -- uninstall    # stop, and don't start again
```

`install` writes a LaunchAgent (`~/Library/LaunchAgents/com.plandesk.runner.plist`) that starts the runner when you log in and starts it again if it stops. It holds the paths of Node and of this checkout: run `install` again after moving the checkout or changing Node.

For a Mac that works with nobody at it:
- **Automatic login.** A LaunchAgent runs only while you are logged in, and Claude Code needs your login keychain. Turn on System Settings → Users & Groups → **Automatically log in as**. macOS offers it only with FileVault off.
- **After a power cut:** `sudo pmset -a autorestart 1` makes the Mac start again by itself. You run it; the runner changes no system setting.
- **Sleep:** while it runs, the runner keeps the Mac awake (`caffeinate`), and lets it sleep again when it stops.

### The desktop app

An editor for the Mac around the same tasks and the same runner: chats with agents, tasks and their plans, the code, a terminal and a preview.

```sh
npm ci && (cd apps/desktop && npm ci)
apps/desktop/scripts/bundle.sh
open "apps/desktop/build/Plan desk.app"
```

The first start asks for your Plan desk password in its own window. **Left:** new chat, what needs you, chats and running tasks, projects. **Middle:** a chat, or a task with its plan. **Right:** changes, files, terminal, preview; ⤢ gives them the whole window.

- **A chat edits right away, in its own copy.** Each chat has a worktree (`~/.plandesk/worktrees/<project>/chat-<n>`) on a branch of its own (`pm/chat-<n>-…`), so your folder stays as it is. You can write while it works, stop it, and undo to before any of your messages. When it wants to do something its permission mode does not allow, it asks you, with everything the step would do on the card.
- **Keep** commits a file, or all of them, to the chat's branch; **Discard** puts it back. Then **Open pull request** pushes the branch and opens the pull request, or, for a project without a remote, **Merge into main** does it on this Mac. With a remote that is not on GitHub you push the branch yourself, in the terminal. Only you can press these. The agent may push its own branch and nothing else: the runner refuses a push to any other branch, and `gh pr merge`.
- **Close and rearrange tasks from a chat.** Ask for it in your own words: "Check my tasks, close what is finished or not needed any more, and put the rest in order." The agent looks at the tasks as they are now and closes them itself: one that waits for your review and is finished becomes **Done**, any other **Closed**, with the reason. A card in the chat shows each with **Undo**, which puts the task back to where it was. To rearrange, it sets priorities, holds ("not before", "after #12") and tags. It leaves alone a task that an agent works on, one with a comment or test results you haven't sent, and drafts you haven't sent, which it cannot see. Only an agent in a chat can close tasks, while it answers you; one that works on a task cannot.
- **Is the account connected?** Beside the account in the message box it says **Connected to Plan desk**, or what is wrong; at the bottom left it says so of every account. The runner asks each account's Claude every five minutes, and every minute while one is not connected; that sends no message and costs nothing. A chat that cannot see your tasks also says so before the agent reads your first message, with the command that helps. Each Claude account signs in to Plan desk by itself, once: `claude mcp login pm`, with `CLAUDE_CONFIG_DIR=<its folder>` before it for an account with a folder of its own. Your next message then finds it connected.
- **A task is as in the web app**: nobody builds before you accept the plan. **Agent's work** beside it shows the run step by step, and **Changes** its branch.
- **The line under the code** says which branch and which worktree you see. Click it, or press ⌘B, for the list of both. A branch switches your own folder to it, and what you did not commit comes along; if git would have to write over something, also a file it ignores such as `.env`, nothing happens and it names the files. A worktree opens: a chat's or a task's with its chat or task, and any other one, also those made outside Plan desk, with its files, changes, terminal and preview. In those the branch stays as it is.
- **What the list does not do:** make, delete or merge branches, fetch, pull, push, or remove worktrees. "Behind", "ahead" and the remote's branches are as of the last fetch. The repository's own hooks do not run at a switch, and a repository that keeps its files behind a program of its own (git-crypt, for example) is switched in the terminal.
- **Files** shows the copy of the chat or the task that is open, the worktree you chose, or your own folder. If the agent changed a file while you were typing in it, saving asks first and shows both. ⌘P opens a file by a few letters, ⇧⌘F searches the project, ⌘S saves, ⌘W closes the file.
- **Terminal** is your own shell in that folder.
- **Preview** starts the project's app and shows its page, apart from Plan desk; **Picture to the chat** puts what you see in your next message. The first time, **Let Claude set it up** reads the project and suggests a command, or you type one. Nothing runs before you press **Start**. If it fails, Claude gets what it printed and suggests another, three times at most, and each waits for **Start** too. A command is saved when its page is there; **Set up again…** starts over.
- **What Claude can read for that**: the project's files, but not `.env` files and other files that usually hold secrets. It is told the names in them, never the values.
- **A database that is not on this Mac** is named before a start, and you press **Start anyway** if that is what you want. Plan desk asks again when the file changes. It knows addresses in the command and in `.env` files; it cannot know what a program does by itself.
- **From GitHub**, on the **New project** page (**+** beside **Projects**), lists the repositories your `gh` can reach: search, choose one, **Clone and add**. The app asks `gh` and never sees its key; **Settings** says who is signed in.
- **A project whose folder is gone** says **Folder not found** and starts nothing. Clone it again from GitHub, choose where the folder is now, or delete the project. When the folder comes back by itself, such as on a disk you plug in again, the project goes on as before. After a new clone, what an agent had only in its old copy is kept in `~/.plandesk/set-aside`, and a note on the task says where.
- **Delete from Plan desk** takes a project out with its tasks and chats, after telling you how many. What agents left in their copies goes to the Trash. Your own folder and the repository on GitHub stay. It is refused while another Mac's runner serves the project.
- **Publish to GitHub…**, for a project without a remote, creates a private repository and pushes the project's main branch. Before that it says how many commits go out, how many files stay because they are not committed, and which files look like they hold secrets.
- **Closing the window** stops nothing. The app stays in the menu bar with everything the menu bar app has: status, **Pause**, **Sign in…**, **New project…**, **Add repository…**, **Past runs…**, **Settings…**, **Tasks at once**, **Start at login**.
- **Agents run in the runner**, not in the app: it has to be running (**Start at login**, or `npm run runner -- run`), and restarted once after an update that brings something new for the app. The app says so when the runner is older than the app needs.
- **It is built for this Mac and this checkout**, as the menu bar app is: build it again after moving the checkout or changing Node. It is signed for this Mac only, so after a new build macOS may ask once whether it may use **Plan desk Safe Storage** in your keychain. That is the key your sign-in is encrypted with: choose **Always Allow**.
- **Not in it yet:** suggestions while you type, "go to definition" across files, a debugger, extensions, and agents other than Claude.

**How it is put together.** The runner answers the app on a socket, `~/.plandesk/runner.sock`, that only your Mac user can open: chats, stopping a run, settings. No call there accepts a plan, pushes, opens a pull request or merges. The app's main process does those, with your sign-in, which the page itself never sees. This stops mistakes; it is not a wall against a program that runs as you.

### The menu bar app

A small app that shows the runner in the menu bar: the connection (connected, reconnecting, sign-in needed), the running tasks, how many wait, each account's health and the last problem.

```sh
apps/macos/scripts/bundle.sh
open apps/macos/build/PlanDesk.app
```

It needs Swift 6.2 or later (Xcode, or the command line tools). Its menu has **Open Plan desk**, **Pause** and **Resume**, **Sign in…**, **New project…**, **Add repository…**, **Agents…** (⌘⇧A), **Settings…**, **Maximum tasks at once** (1 to 8), **Start at login** and **Quit**.

- **New project…** makes a project from scratch: describe it, press **Suggest names** for five names from Claude (Haiku, on the default account, a few seconds), pick one or type your own, and **Create**. It makes the folder (in the folder most of your repositories are in, or one you choose, remembered; choose a folder that is a repository itself and it goes beside it), a git repository on `main` with `README.md` and your description as `PROMPT.md` in its first commit, and the runner serves it at once. The window then shows the project made, until you choose **Make another project**. It has no GitHub remote: its work stays on branches until you add one, or publish it from the desktop app. The window is also in **Settings…** beside **Add repository…**.
- **Agents…** opens a window with the runner's runs on the left (running first, then the newest), the chosen run's activity in the middle (thinking, messages, reads, edits with their diff, commands with their whole output, the hand-in check) and its task's git state on the right (branch against the default branch, commits, changed files with their diff), with buttons that open the task's folder in Finder, Cursor or VS Code, or Terminal, and the task in Plan desk. A running task in the menu opens it at that run. See [Watching a run](#watching-a-run).

- **It never talks to Plan desk.** It reads `status.json`, changes `paused` and `max_active_tasks` in `config.json` (every other line of the file stays as it is), and runs the runner's own commands for the rest: `login`, `add`, `new`, `names`, `install`, `uninstall`, and for the settings window `config`, `set` and `remove`. So the window and a terminal follow the same rules and say the same sentences.
- **Settings…** opens a window with the runner's [settings](#settings):
  - **General:** the address of Plan desk, the default account, tasks at once, and the longest run in minutes.
  - **Accounts:** for each one its permission mode, and **Tool servers**: all of the account's, Plan desk only, or Plan desk and the ones you tick (the runner lists every server it has seen that account's runs load; a name it has not seen yet can be typed in).
  - **Repositories:** for each one its test command, how its work is handed in (a pull request, a branch on this Mac, or as the remote decides), and **Remove**; then **Add repository…**.

  What you change is a draft: **Save** sends the changes together, and only what you changed, so a change made elsewhere meanwhile (**Pause**, a `set` in a terminal) is kept. **Revert** reads the file again. Closing the window with changes that are not saved asks first, and so does **Quit**. The runner checks every value: what it refuses stays in the form, under its sentence. While another command of the runner runs (a sign-in waits for its browser for minutes), the window still opens and shows the settings; changes wait until that command is over, and the window says so. **Add repository…** and **Remove** act at once; Remove asks first, and leaves the folder, its branches and its worktrees. Saving another address while agents run asks first too: the runner stops them and starts over with the new Plan desk.
- **What stays elsewhere.** `bypassPermissions` and a third account are written in the file by hand: an account that has `bypassPermissions` shows it, and loses the choice once another mode is saved. **Run by**, **Model** and **Effort** are set in the web app.
- **Start at login** is `install` and `uninstall`: switching it off also stops the runner that launchd started.
- **It is built for this Mac and this checkout.** The script writes the paths of Node and of the runner into the app. Build it again after moving the checkout or changing Node.
- **One notification:** "sign in again", when the runner's sign-in is lost. Everything about tasks stays in the web app.

### What to know

- **A Plan desk older than the runner** (the hosted app before this version is deployed) has no runner side. `status` says the address answered but not as Plan desk's runner side does, and the runner asks again at most once a minute. `login` says so before it opens the browser, and stores nothing: such a Plan desk would sign the runner in with a token that opens the tasks themselves.
- **Sign-in lost.** After 90 days offline, or when you remove the client, the runner needs `login` again, and someone at the Mac. It can't report that to Plan desk: `status` and the menu bar say so. Until then it does not ask Plan desk for a token again; a `login` is picked up at once.
- **A runner that dies** (a crash, a power cut) says nothing. When it starts again it stops the agents it left behind, and tells Plan desk that the runs it had are over; their sessions go on in new runs.
- **A server restart.** For the seconds before the runner says hello again, a `/pm:work` session could pick up one of the runner's tasks. A draft can't be claimed twice; an accepted plan could be started by both.
- **Old sessions.** Claude Code keeps a session for 30 days. A task idle for longer starts a new session, which reads the whole history with `get_task`.
- **Two Macs, one project.** Should two connected runners serve the same project, one gets all of its tasks and the other none.
- **A Claude Code update** can change the CLI's flags or output. `doctor` shows each profile's version, and a run that fails before its session starts files a Problem.

## The loop

1. **Create** an issue (small fix) or a feature (bigger work) in a project: **New task** (or press `c` on the list), then choose the kind on the form. Add screenshots by pasting, dropping or picking files.
   - **Save as draft**: only you can see it.
   - **Save and send to Claude**: Claude can pick it up.

   For a task that needs only a title, use the line at the top of the list: pick Issue or Feature, type the title and press Enter. It is saved as a draft and you stay on the list (**Added #33 to Drafts. Open it** to add details).

   Tick **Add another after saving** to file several in a row: the form stays open, says what it saved (**Sent #31 to Claude. Open it**), and keeps the kind, priority and tags for the next one.

   A new task you haven't saved is kept in this browser, per project. After a reload or a closed tab, the form opens with it and says **Restored what you were writing**; **Discard** empties it. Screenshots are not kept.

   Claude can file tasks too (`create_task`), for open questions or follow-ups it finds. They arrive as drafts marked **by Claude**; send, edit or delete them like your own. Claude can read the drafts it filed but can't plan them until you send them, and it never sees yours.
2. **Claude plans.** It claims the task, reads it and its screenshots, looks at the code without changing it, and submits a plan with the questions it can't decide itself.
3. **You review.** The line under the title says what the task needs from you, and links to the first open question. Answer the questions and add comments. Where Claude recommends an answer, **Use this** puts it in your answer box, and **Answer the N open questions with Claude's recommendations** fills all of them; you can still edit each one. If a question is unclear, use **Explain this question** or **Suggest an answer**. To understand the plan itself, with or without questions, use **Explain this plan** or **Ask about the plan** under it; the plan stays waiting for you. The helper sees the whole task and plan, but nothing it writes is sent anywhere. **Use as my answer** copies a suggestion into your answer box, where you can still edit it. The other sections have the same two links: **Explain the task** / **Ask about the task** under the description, **Explain the progress** / **Ask about the progress** under Progress from Claude, **Explain the steps** / **Ask about the steps** under Test it, and **Explain Claude's check** / **Ask about the check** under Claude's check. Each answer is about that section, in plain words.
4. **Reply.** **Request changes** or **Accept plan** first shows the exact text Claude will receive. A comment you typed but didn't add goes with it: you don't have to press **Add comment** first. If anything changes before you press send, the app refuses and shows you the new text. Accept needs every question answered. In the Accept preview, tick **Claude may mark it done when it finishes** if you don't need to review the result: Claude's `submit_for_review` then marks the task done. It still comes to you if Claude gives you test steps, or if you left an unsent message for Claude. Until Claude finishes, you can untick it (or tick it) on the task page, under the tags and priority.

   After Accept, Send and Mark done, the Reply panel links the next task in the project that needs you (**Next: #14 …**), or says nothing else does. When other projects still need you, it says how many and links the home page.

   **Questions about the plan.** Write the question as a comment and press **Request changes**. Claude answers under **What changed** in the next revision and changes the plan only where its answer requires it.

   **What changed in the text.** From revision 2 on, **Changes from revision N** in the plan's header shows the plan's text line by line against the revision before: removed lines in red with a −, added ones in green with a +, and long unchanged stretches folded (**Show the whole plan** unfolds them). Press it again for the plan as usual.
5. **Claude implements** only after `start_implementation` succeeds, which needs your acceptance. If the plan has to change midway, Claude submits a new revision and you accept again.

   **Message Claude.** While Claude plans or builds a task, you can still write to it, for example to answer a question it asked in a progress note. Write in **Message Claude**, then press **Send to Claude**: what you typed goes with it. **Add to message** (or Cmd/Ctrl+Enter) keeps a comment as a draft if you want to write several first. You see the exact text first, as with every reply. The task keeps its status. Claude can't miss the message:
   - its next progress report returns the message to it;
   - a plan accepted but not started carries the message in its brief;
   - Claude can't submit a plan or hand in its work until it has read the message.
6. **Review.** When Claude submits its work, **What Claude did** shows its summary right under the description, and the accepted plan is folded (one click opens it). Test it, then **Mark done** or **Request changes**. Claude usually adds test steps: see [Testing with a checklist](#testing-with-a-checklist).

**What a button does.** An ⓘ beside a button or a tick box says what it does before you press it. Point at it with the mouse, or click or tap it to keep the explanation open; Esc, or a press anywhere else, closes it. It stands beside the Reply panel's buttons, the two **Claude may mark it done** boxes, **Priority**, the hold, a draft's own buttons, **Answer … with Claude's recommendations**, the form's save buttons and **Add another after saving**, the list's **Add** and **Send all to Claude**, and **Notify me**.

**Whose turn it is.**
- **Needs you** is the home page (the **Plan desk** name and **Needs you** in the top bar open it): every task that waits for you, from all projects, in one list. Each project is a group, the one with the most urgent task first; inside a group, high priority comes first, then the newest. Each row says what the task wants (**Read the plan**, **Read plan revision 3**, **Test 4 steps**, **Review the work**) and how long it has waited. A task leaves the list when you answer it, and a new one appears without a reload. With nothing waiting, the page links the project you used last.
- **Away from the page**: the count is in the tab title, and the tab's icon gets an amber dot. Switch on **Notify me** (in the top bar on a computer, on the home page on a phone) and the browser shows a notification when a task starts to need you, even when Plan desk is closed. See [Notifications and the phone app](#notifications-and-the-phone-app).
- **With Claude**: the list, the board and the task page say when Claude last called for the project: "Claude is connected" (a call in the last 3 minutes), "Claude's last call: 12 min ago", or, after 30 minutes with tasks waiting for it, a hint to run `/pm:work` again. An accepted plan on hold doesn't count as waiting, unless you wrote on it. A working Claude calls at least every two minutes.
- **Connection lost**: the page stays as it is, with what you typed, and says **Couldn't refresh this page. Trying again…**; the top bar shows **Reconnecting…** until live updates are back. A button pressed meanwhile says why it didn't work (**Can't reach Plan desk. Check your connection and try again.**), and what you typed stays.

**On a phone**, the main actions for the task (Accept plan, Request changes, Mark done, Send results, Message Claude) stay in a bar at the bottom while the Reply panel is off screen. Deleting a draft comment can be undone for 6 seconds.

Each task page has **What Claude sees**, showing the full text Claude gets for that task. **Sent to Claude** lists every message you sent, and when Claude read it.

A task number such as #8 in a plan, a progress note or a question links to that task. "PR #13" and code are left as they are.

### Notifications and the phone app

Plan desk can be installed like an app, and it notifies you when a task starts to need you: a plan to read, work to review or to test.

- **Computer:** switch on **Notify me** in the top bar and allow notifications when the browser asks.
- **Android:** open Plan desk in Chrome and switch on **Notify me** on the home page. Installing it (Chrome's menu → **Add to Home screen**) is optional.
- **iPhone, iPad** (iOS 16.4 or later): open Plan desk in Safari, tap Share → **Add to Home Screen**, open **Plan desk** from the Home Screen and sign in. Then switch on **Notify me** on the home page. A Safari tab can't notify; the home page says so.

What to expect:
- **A first notification comes at once**, so you see that it works. If it couldn't go out, the switch says so and the reason is on the Problems page.
- **One new task** is named ("Read the plan: #12 Fix the login button (shop)") and a click opens it. **Several at once** are counted ("3 tasks need you: 2 in shop, 1 in blog.") and a click opens the home page. A newer notification replaces the one before.
- **Each browser has its own switch.** The 20 browsers switched on last are kept. Switch it off in a browser and that browser is forgotten.
- **Signing out** (public mode) stops the notifications in that browser first. They come back when you sign in there again, if the switch was on.
- **A finished build whose review has not started after an hour** is told once, with the reason. A build that was sent back is not.
- **Your own moves don't notify**, and neither does what was already waiting when you switched it on.
- **Without push** (an older browser, or a browser cut off from its push service), a computer still shows a notification while a Plan desk tab is open and in the background. The ⓘ beside the switch says when that is the case.

How it travels: the server sends each notification to the push service of the browser's maker (Google for Chrome, Mozilla for Firefox, Apple for Safari), which wakes the browser. The text is encrypted so that only your browser can read it. The push service sees the app's address as the sender's contact (see `PM_PUSH_CONTACT` under [Public mode](#public-mode-a-server)). Nothing is sent to a push service until a browser switches **Notify me** on. Push needs `https` (or `localhost`).

### Testing with a checklist

Claude gives you step-by-step checks in two cases:
- with finished work (`submit_for_review`);
- when only you can check something, like a page on your iPhone or a sign-in with your account. Claude files those as a test (`create_task` with `test_steps`). A test skips the draft stage: it goes straight to **Needs you**, tagged QA.

Either way, the task reads **Ready to test**, and its page shows **Test it**:

1. Each step says what to do and what you should see. Mark it **Works**, **Doesn't work** or **Skip**. You can add a note, and add screenshots, which open the photo library or the camera on a phone.
2. Your results save as drafts while you go. Claude sees nothing until you send.
3. Finish:
   - **Send results to Claude** shows the exact message first: failed and skipped steps in full, with your notes and screenshots, and passed ones by number. Claude then plans what to do about them, and you accept the plan as usual.
   - **Mark done** closes the task. If steps failed and you never sent them, it asks first, because Claude won't see them.

   - **Ask Claude to check** (once every step is marked) sends your results and screenshots to Claude without sending the task back for changes. Claude looks at them and answers on the task page: **Looks right** or **Found a problem**, with a note. Tick **Claude may mark it done if everything looks right** in the preview to let Claude finish the task. Otherwise you mark it done yourself after reading its answer. While Claude checks, the task reads **Claude is checking** and sits under **With Claude**. If Claude finds a problem, **Request changes** sends it back for a plan as usual. A Claude session started before this feature existed needs a reconnect (`/mcp`) to get its `finish_check` tool; until then it tells you so.

   If everything passed and you have nothing to add, mark it done. To have Claude carry on anyway ("all good, now do the next step"), add a comment and send.

Sending freezes the round. The next time Claude hands the work back, it adds a new round, and earlier rounds stay on the page, read-only.

Comments on a plan or a review can carry screenshots too (**Add screenshot** under the comment box).

A click on any screenshot opens it in the page, fitted to the window: **Previous** and **Next** (or the arrow keys, or a swipe on a phone) step through the others in the same place, **Actual size** shows a big one at full size, and Esc or **Close** returns to the task. Cmd/Ctrl-click still opens it in a new tab.

### Keeping the list tidy

- **Priority**: **High**, **Normal** or **Low**, on the new-task form and under the title of any task. Claude takes higher priority first within each step of its work: an accepted plan still comes before a queued draft, but among queued drafts the High ones are planned first. The list and the board sort by it too (then newest first), and show High and Low as a badge. Claude may suggest a priority when it files a task, and can change the priority of a task it can see when you ask it to (`set_priority`); you can change it any time.
- **Hold**: a task can wait for a day, for other tasks, or both. On the task page, **Put on hold…** takes **Not before** (a date) and **Waits for tasks** (numbers like `#6, #12`, from the same project). A hold stops only the start of building: Claude still writes the plan and you still review it, but `start_implementation` is refused and `wait_for_activity` doesn't hand the task out. The hold ends by itself on that day (the day begins at 00:00 UTC) once every task it waits for is done. A task you closed is never done, so it keeps blocking: the page says so, and you change the hold or reopen that task. The row in the list, on the board and on **Needs you** shows **On hold until 9 Dec, for #6**, and the page of #6 says which tasks wait for it. Tasks can't wait for each other in a circle. Claude can set and clear a hold too (`set_hold`), and is told to change one only when you ask. It can't take a wait on your own unsent draft out of a hold, and the app tells it what each call removed. Once building starts, the hold is gone.
- **Notes from Claude**: Claude can leave a note on any task it can see, whatever the task's status, without changing anything else (`add_note`). It uses one to say that a task's text is out of date, that a task can start now, or which other task it belongs with. The task page shows the notes right under the description. Until you open the task, its row in the list, on the board and on **Needs you** carries a **Note** mark. A done or closed task with such a note stays in view: it shows under Done beyond the latest few, and under Closed while that group is folded (on the board, the Closed column appears with just that task). A note is not a question: Claude's questions still come with a plan. Notes can't be edited or deleted, and they send no notification.
- **Related tasks**: a task page lists the tasks it mentions (`#12` anywhere in its description, plan, questions and their options, answers, comments, progress, Claude's notes, checks, test steps or close reason) and the tasks that mention it, with their status. Mentions in code, inside links, and GitHub pull requests ("PR #13") don't count, and only tasks in the same project are listed.
- **Tags** say what a task asks of you:

  | Tag | Meaning |
  |---|---|
  | Question | needs your decision |
  | QA | you test it |
  | Bug | something is broken |
  | Ops | servers, cloud, data, cleanup |
  | Manual | only you can do it |

  You set them when you write a task, or with **Edit tags** on any task, at any time. Claude adds them when it files a task (`create_task`) and can retag tasks it can see (`tag_task`). Tags are labels only: they don't change what Claude may do.
- **Search**: by words in the title, or by number (`#12`). Press `/` to jump to the box. A search also looks in Done and Closed.
- **Filters**: Issues or Features, one tag, and the area. The area is the label before the colon in a title ("Chart: crosshair sync"). Claude starts the titles of the tasks it files that way. The search and filters stay as you set them, per project, until you close the tab, and Back returns you to where you were in the list.
- **Done and Closed** stay out of the way: the list shows the 5 most recently finished tasks with **Show all N**, and Closed is folded until you press **Show**.
- **List | Board** at the top switches the view, and the app remembers your choice in this browser. The board shows one column per stage, in the order a task moves: **Draft**, **Planning** (queued or being planned), **Plan for you**, **In progress** (plan accepted or being built), **Review** (needs review, ready to test, or Claude is checking) and **Done**. The columns waiting for you are highlighted. The Done column shows the latest 10, with **Show all N**. **Show closed** adds a Closed column. Each card's badge shows the exact status, and the filters apply to both views. On a phone, swipe the board sideways.
- **Send all N to Claude**, on the Drafts group (or the Draft column), sends every draft in the current view at once.
- **Close task…**, at the end of the row under the title, drops a task you no longer want ("won't do"), in any status except Done, with an optional reason Claude sees. Claude stops working on a closed task and is refused if it tries. On your own drafts, use **Delete** instead. Close the drafts Claude filed rather than deleting them: Claude still sees a closed task, so it won't file it again.
- **Reopen task…**, in the same place on a done or closed task, brings it back after it says what will happen. A done task ("it broke again") returns to your review: write what is wrong as a comment and press **Request changes**, and Claude plans the fix. If you had let Claude mark it done, that permission is taken back, and a check you had asked for but didn't wait for is dropped. A closed task returns to the status it had when you closed it (a plan that was waiting for you waits again), and Claude may work on it again; it is told the task was reopened.

## Problems

**Problems** in the header lists what went wrong, so you can fix it or improve the app. The red count is the number of open errors; warnings don't add to it.

| From | Errors | Warnings |
|---|---|---|
| Server | something broke while answering a request, a crash, a file missing on disk | the app refused something you clicked, a body that wasn't valid JSON, a restart after a crash, a notification that a push service refused or that couldn't reach it |
| Claude | a tool failed | a tool call was refused (for example `start_implementation` before you accepted the plan) |
| Helper | the call to OpenRouter failed | the helper isn't set up (`OPENROUTER_API_KEY`) |
| Sign-in | | a wrong password, a lockout, a connector whose sign-in was refused |
| Browser | a crash in this web app, on any device | **Notify me** couldn't be switched on in that browser |
| Runner | the runner gave up on a step after 3 attempts | a run that ended before its session started, a hand-in that nothing checked |

- **Grouped:** each kind of problem is one row with a count and when it was last seen.
- **Resolve** hides a row until it happens again. Then it comes back, marked **Came back**. Resolved rows are deleted after 30 days, and at most 500 rows are kept.
- **Make it a task** files a private draft issue, tagged Bug, with the details, in the project you pick. Edit it and send it to Claude as usual.
- **Claude's last call:** the page says when Claude's last call reached the server. If Claude reports an error (like a 503) and that time didn't change, the call never reached the app: the problem is between Claude and the app. If the last attempt was refused because the sign-in expired, the page says so: run `/mcp` in that session and reconnect.
- **Never stored:** passwords, tokens, cookies, request bodies or files. API keys and bearer tokens in error messages are replaced with `[redacted]`.

Problems live in the app's database, so a deploy doesn't wipe them. The server log (`docker logs`) also gets one line per problem.

## Statuses

| Status | Meaning |
|---|---|
| Draft / Queued | Yours until you send it. Queued means Claude can pick it up. |
| Claude is planning | Claude is writing or revising the plan. |
| Waiting for you | A plan revision needs your answers and decision. |
| Plan accepted | Claude may start implementing. |
| Building | Claude is implementing the accepted plan. |
| Being checked, In review, Being fixed, Being finished, Going to GitHub | The build is finished, and a runner [checks and reviews](#the-review) it before it is yours. |
| Needs review | Claude says it's done. Test it. |
| Ready to test | Claude gave you test steps: work through the checklist. |
| Done | You marked it done. |
| Closed | You closed it ("won't do"). Claude doesn't work on it. |

## MCP tools

| Tool | What it does |
|---|---|
| `register_project` | Creates the project for a repository, or finds it if it exists. Its reply names every tool of the server (see **New tools** below). |
| `list_tasks` | Lists tasks with the next allowed step for each. |
| `get_task` | Returns the full task: description, screenshots, every revision, your messages word for word, and progress. It marks your messages as read. |
| `peek_tasks` | A short view for looking only: it changes nothing and leaves your messages unread. Per task: status and how long it has had it (an edit of the task's text restarts that count), priority, hold, the first 400 characters of the description, the latest plan's revision, state and first 600 characters, the questions waiting for you, Claude's latest note, how many of your messages Claude hasn't read, and the next step. With `task_ids` (at most 50) it shows those; without, every task Claude can see that isn't done or closed, or the ones with `status`. A number it can't show is named on its own line. |
| `create_task` | Files an issue or feature as a draft, with optional `tags` and `priority`. It waits for you to send it; Claude sees its own drafts, never yours. With `test_steps` it files a test for you instead, which goes straight to **Needs you**. |
| `tag_task` | Replaces the tags on a task Claude can see. |
| `set_priority` | Sets the priority of a task Claude can see: `high`, `normal` or `low`. Claude is told to use it only when you ask, or on a task it filed. |
| `add_note` | Adds a note to a task Claude can see, in any status: its text is out of date, it can start now, it belongs with `#12`. It changes no status and no plan, and marks none of your messages read. |
| `set_hold` | Puts a task Claude can see on hold: `not_before` (a day, `YYYY-MM-DD`, or `null`) and `waits_for` (task numbers, `[]` for none). Both are required, because the call states the whole hold: what it leaves out is taken out, and `null` with `[]` clears it. The reply names what the call removed. A wait you set on a draft Claude can't see stays: Claude must name it again, and can't drop it. Claude is told to set a hold when you ask, or when the task or its plan says it must wait, and to change or clear one only when you ask. |
| `claim_task` | Takes a queued draft so Claude can plan it. |
| `submit_plan` | Submits a plan revision with questions. Refused while a plan is waiting for you. |
| `start_implementation` | The only way to start building. Returns the accepted plan and all your answers. Refused while the task is on hold. Takes Git context (below). |
| `report_progress` | Adds a progress note while Claude implements. The reply carries any message you sent on the task. Takes Git context. |
| `submit_for_review` | Hands finished work to you for testing, with optional `test_steps` for your checklist. If you ticked **Claude may mark it done when it finishes** and there are no test steps, it marks the task done instead. Takes Git context. |
| `finish_check` | Answers your **Ask Claude to check**: `ok` and a `note`. With your tick and `ok: true`, it marks the task done. Refused until Claude has read your results with `get_task`. |
| `wait_for_activity` | Returns the next work, or waits for some (`timeout_seconds`, default 100, at most 110). Use a lower value if a client cuts long calls short. While a [runner](#runner) serves the project, it lists only the tasks set to run by hand. |

**New tools.** A Claude session reads the tool list once, when it connects. After the server gets a new tool, a session that was already connected doesn't have it. `register_project` therefore answers with the names of all the server's tools and tells Claude to ask you to reconnect if one is missing from its own list. In Claude Code, run `/mcp`, pick the server and reconnect.

**Git context.** `start_implementation`, `report_progress` and `submit_for_review` take optional `branch`, `worktree_path`, `pr_url` and `commit_sha`. Each call updates the fields it passes; the others keep their value. The task page shows the branch, a link to the pull request, the commit (linked to GitHub when the PR is there) and the worktree; the task list shows the branch and the PR link. `pr_url` must be an http(s) URL, `commit_sha` 7 to 64 hex characters.

## Helper

The helper calls a model through [OpenRouter](https://openrouter.ai) (`OPENROUTER_API_KEY`). It only returns text to your browser:
- no tools, no write path, nothing is sent to Claude Code;
- it sees the task as Claude sees it, including screenshots (up to 8, 4 MB each);
- pick the model in the helper panel (remembered per browser). The default is Claude Haiku 5.5; set `PM_HELPER_MODEL` to another key from `server/helperModels.ts` to change it. Add or retire models in that file;
- each reply shows the model, tokens and cost (OpenRouter's figure, or `≈` a list-price estimate);
- **Cancel** or closing the panel aborts the upstream request.

Without `OPENROUTER_API_KEY` the app runs normally and the helper says what is missing.

## Public mode (a server)

Set `PM_PUBLIC_URL` (e.g. `https://pm.example.com`) and `PM_OWNER_PASSWORD` (12+ characters). Then:
- the UI and `/api` need a sign-in with the owner password (an HttpOnly session cookie, 30 days);
- `/mcp` needs an OAuth access token. MCP clients get one through OAuth 2.1 with dynamic client registration and PKCE: you approve each new client by entering the owner password once. Access tokens last an hour and refresh for 90 days;
- `/runner` needs a token with the `runner` scope, which only the [runner](#runner)'s `login` asks for. The two kinds don't overlap: a runner's token is refused on `/mcp`, and a session's token on `/runner`;
- a refresh token that was just used stays good for 60 seconds, or until the new token is first used, so an answer lost on the network doesn't sign a client out. A second use is recorded on the Problems page;
- only `PM_PUBLIC_URL`'s host (and localhost, for health checks) is accepted; `/healthz` is open;
- the files a phone fetches to install the app are open too: `/manifest.webmanifest`, `/sw.js` and the three icons. They are the same for everyone and hold nothing of yours.

Other variables: `PORT` (default 4317), `PM_HOST` (default 127.0.0.1), `PM_DATA_DIR` (default `data/`), `OPENROUTER_API_KEY` and `PM_HELPER_MODEL` (see [Helper](#helper)), and `PM_PUSH_CONTACT`: the contact that push services get with every notification, as a `mailto:` or `https:` address. Without it they get `PM_PUBLIC_URL`, or a placeholder when the app runs locally.

## Deploy

Every push to `main` runs `.github/workflows/deploy.yml`: typecheck, tests and build, then the image goes to Artifact Registry and `deploy/vm/bin/pm-deploy.sh` replaces the `pm-app` container on `tv-vm` (https://pm-34-7-55-228.sslip.io). It follows the VM's contract shared with the trading app and ClickShield:
- GitHub authenticates through Workload Identity Federation as `github-deployer@` and reaches the VM over IAP SSH;
- secrets (`openrouter-api-key`, `pm-owner-password`) are read on the host with the VM's service account and handed to the container in an env file on tmpfs;
- Caddy belongs to the trading app. The site (`deploy/vm/site/`) goes in only through `tv-deploy.sh site-apply pm`, and only when it changed;
- `pm-app` sits on its own internal `pm-edge` network (Caddy reaches it there) and its own `pm-out` network for egress. It runs with a read-only root, no capabilities and 384 MB;
- data lives in `/var/lib/pm/data` (SQLite and uploads). A container that does not become healthy is rolled back to the previous image.

Pull requests run only the checks. To redeploy without a commit, run the workflow from the Actions tab (Run workflow on `main`). Each deploy ends with a notice naming the new and the previous image, then checks the public `/healthz`.

Caddy's site is changed only outside 22:00–00:05 UTC (the trading app's daily close). A deploy that changes `deploy/vm/site/` in that window still starts the new container, then fails and asks you to run it again later.

On the VM:
- `sudo /bin/bash /var/lib/pm/release/bin/pm-deploy.sh status` shows the container, the active and previous image, health and the last log lines;
- `sudo /bin/bash /var/lib/pm/release/bin/pm-deploy.sh deploy <image@sha256:…>` runs an earlier image by hand.

## Development

```sh
npm test             # domain rules + end-to-end flow over HTTP and MCP, and the runner against a stand-in CLI
npm run typecheck
(cd apps/macos && swift build && swift test)    # the menu bar app
cd apps/desktop && npm test && npm run typecheck # the desktop app
npm run test:app                                # in apps/desktop: drives the real app against an example Plan desk
```

Layout:
- `server/domain/tasks.ts`: every state change and its guards, shared by the UI API and MCP.
- `server/domain/render.ts`: builds every text Claude receives.
- `server/mcp.ts`: the MCP tools and the `work` prompt (`workPrompt()`).
- `plugin/`: the `pm` plugin for Claude Code; `plugin/commands/work.md` is `/pm:work`. `.claude-plugin/marketplace.json` makes this repository its marketplace.
- `server/helper.ts`, `server/helperModels.ts`: the helper and its models.
- `server/auth.ts`: public mode's owner login and OAuth.
- `server/api.ts`: the REST API for the UI.
- `server/runnerApi.ts`: the five `/runner` routes: the event stream, the queue, hello, a run's state, problems.
- `server/push.ts`: notifications by Web Push, on Node's own crypto: the message encryption, the sender's signature, the subscribed browsers, and when a push goes out.
- `server/publicPost.ts`: the request to a push service: a POST that only ever connects to a public address.
- `web/src/`: the React UI. The text behind every info icon is in `components/Explanations.tsx`; `components/Info.tsx` is the icon itself.
- `web/public/`: what makes the UI installable: the service worker (`sw.js`), the manifest and the icons.
- `runner/`: the [runner](#runner), TypeScript that Node runs directly, with no dependency of its own. `index.ts` has the commands, `settings.ts` what a change to the settings may touch, `loop.ts` the runner itself, `scheduler.ts` decides what to start, `worktree.ts` and `lock.ts` do the git work, `drivers.ts` starts the CLI and reads its output, `checks.ts` what a finished build must hold, `gate.ts` the same as a check on the agent's call, `chores.ts` and `deliver.ts` what the runner does itself (look again, push, pull request), `review.ts` the review, `antigravity.ts` and `build.ts` a build by Antigravity, `keep.ts` puts back what such a build must not change, `guard.ts` what an agent may not run, `auth.ts` the sign-in, `launchd.ts` the LaunchAgent, `status.ts` the file the menu bar app reads.
- `runner/local/`: the runner's socket for the desktop app. `runner/chat/`: chats: the CLI's two-way mode, the copies, undo, keep and discard, and the chat's own tool, which closes tasks (`close.ts`, and `tools.ts`, the program each chat's CLI starts for it). `runner/desks.ts`: whether each account reaches Plan desk.
- `apps/desktop/`: the desktop app, on Electron, with its own `package.json`. `src/main` is what has the owner's rights (the sign-in, files, git, terminals, the preview), `src/shared/bridge.ts` every call the page may make, `src/renderer` the page. It shows the web app's own task pages, from `web/src`. `tests/support/desk.ts` starts an example Plan desk with a stand-in for `claude`.
- `apps/macos/`: the menu bar app, a Swift package. `Sources/PlanDeskCore` reads the status, edits the config and starts the runner's commands, and holds the settings window's model (what it reads, what it sends and when it asks), and is what the tests cover; `Sources/PlanDesk` is the menu, the settings window and its alerts.
- `docs/design.md`: the rules in more detail.

**Changing what the runner writes for the app.** The menu bar app reads `status.json` with its own model. `tests/runner-client.test.ts` compares the Swift tests' fixture (`apps/macos/Tests/PlanDeskCoreTests/Fixtures/status.json`) with what the runner writes, byte for byte, so a change to the status fails there first: write the fixture again and change `RunnerStatus.swift` with it. The settings window reads what the `config` command prints in the same way: `tests/runner-cli.test.ts` compares that with the fixture `config.json` beside it, and `Settings.swift` is what changes with it.

**Swift tests without Xcode.** With only the command line tools selected, SwiftPM leaves the test macros' plugin folder out of every other test build ("plugin for module 'TestingMacros' not found"). `apps/macos/Package.swift` adds it back in that case, and adds nothing when Xcode is selected.

**Changing the work prompt.** `/pm:work` and the server's `work` prompt must send the same text. After you change `workPrompt()`, copy its output into `plugin/commands/work.md` below the frontmatter (`tests/plugin.test.ts` fails until they match and shows the difference), and bump `version` in `plugin/.claude-plugin/plugin.json` so installed copies see an update. Check the plugin with `claude plugin validate .`.

Not in this version: video attachments, comments tied to specific plan lines, notes to Claude mid-implementation, editing a task after Claude claims it, more than one user, running a task in the cloud, and agents other than Claude Code on the runner.
