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

The connection is required: without it Claude can't read or change a task. The plugin is a shortcut. It has no tools and never contacts the app; it only tells Claude what to do with the connection's tools.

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
| In progress | Claude is implementing the accepted plan. |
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
| `wait_for_activity` | Returns the next work, or waits for some (`timeout_seconds`, default 100, at most 110). Use a lower value if a client cuts long calls short. |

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
npm test             # domain rules + end-to-end flow over HTTP and MCP
npm run typecheck
```

Layout:
- `server/domain/tasks.ts`: every state change and its guards, shared by the UI API and MCP.
- `server/domain/render.ts`: builds every text Claude receives.
- `server/mcp.ts`: the MCP tools and the `work` prompt (`workPrompt()`).
- `plugin/`: the `pm` plugin for Claude Code; `plugin/commands/work.md` is `/pm:work`. `.claude-plugin/marketplace.json` makes this repository its marketplace.
- `server/helper.ts`, `server/helperModels.ts`: the helper and its models.
- `server/auth.ts`: public mode's owner login and OAuth.
- `server/api.ts`: the REST API for the UI.
- `server/push.ts`: notifications by Web Push, on Node's own crypto: the message encryption, the sender's signature, the subscribed browsers, and when a push goes out.
- `server/publicPost.ts`: the request to a push service: a POST that only ever connects to a public address.
- `web/src/`: the React UI. The text behind every info icon is in `components/Explanations.tsx`; `components/Info.tsx` is the icon itself.
- `web/public/`: what makes the UI installable: the service worker (`sw.js`), the manifest and the icons.
- `docs/design.md`: the rules in more detail.

**Changing the work prompt.** `/pm:work` and the server's `work` prompt must send the same text. After you change `workPrompt()`, copy its output into `plugin/commands/work.md` below the frontmatter (`tests/plugin.test.ts` fails until they match and shows the difference), and bump `version` in `plugin/.claude-plugin/plugin.json` so installed copies see an update. Check the plugin with `claude plugin validate .`.

Not in this version: video attachments, comments tied to specific plan lines, notes to Claude mid-implementation, editing a task after Claude claims it, and more than one user.
