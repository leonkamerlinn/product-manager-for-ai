# Plan desk: how the app works

This document describes the app in the repository `product-manager-for-ai` (product name: **Plan desk**). It is written for an AI assistant that cannot read the source code. It is complete enough to answer questions about how the app behaves, to help write tasks for it, and to discuss changes to it.

It was written from the code on 11 December 2026 (commit `607bfe7`, version 0.1.0). Cloud account identifiers and secrets are left out on purpose.

Section 22 and the lines that name the runner were added on 12 December 2026 from the branch `feat/runner`. That branch is not merged, so the hosted app does not have the runner yet.

Contents:

1. What it is
2. Who takes part
3. The workflow from start to finish
4. Tasks and statuses
5. The rules the app enforces
6. Features in detail
7. The web UI
8. Claude's side: the MCP server
9. The texts Claude reads
10. The REST API for the browser
11. Architecture and code layout
12. Data model
13. Sign-in and security
14. Notifications
15. The Problems page
16. The helper
17. Running, configuration and deploy
18. Development conventions
19. Limits and numbers
20. What is not built
21. Glossary
22. The runner

---

## 1. What it is

Plan desk is a small web app for planning software work with Claude Code (Anthropic's coding agent). It has one user, the owner.

The idea in four sentences:

1. The owner writes **tasks** (issues and features, with screenshots) in a browser.
2. Claude connects to the app over **MCP** (Model Context Protocol), takes a task, reads the code, and writes a **plan** with the **questions** it cannot decide itself.
3. The owner answers, comments, and either requests changes or **accepts** the plan in the browser.
4. Claude may start building only after the plan is accepted. When it finishes, the owner tests the work and marks the task done.

Two promises hold everywhere in the app:

- **Nothing is built before the owner accepts a plan.** The server enforces this; it does not depend on Claude behaving well.
- **The owner always sees the exact text Claude will receive** before it is sent.

It runs in two ways:

| | Address | Sign-in | How Claude connects |
|---|---|---|---|
| **Hosted** | `https://pm-34-7-55-228.sslip.io` | Owner password | OAuth, as a claude.ai connector or from the Claude Code CLI |
| **Local** | `http://127.0.0.1:4317` | None | Plain HTTP from Claude Code on the same machine |

Every push to the `main` branch deploys the hosted app.

## 2. Who takes part

| Actor | What it is | What it can do |
|---|---|---|
| **The owner** ("you" in the UI) | The single human user | Everything in the web UI: write tasks, answer, accept, test, mark done, close |
| **Claude** | Claude Code, or Claude on claude.ai, connected over MCP | Only what the 16 MCP tools allow: read released tasks, plan, build after acceptance, report, file new drafts |
| **The helper** | A separate model called through OpenRouter, inside the web UI | Only returns text to the browser. It explains and suggests. It cannot write anything and never talks to Claude |
| **The app** | One Node.js server with a SQLite database | Holds all state and enforces every rule for both the browser and Claude |
| **The runner** (optional) | A program on the owner's Mac (section 22) | Starts Claude Code for one step of one task. It reads the work queue and reports what runs. It closes tasks when the owner asks for that in a chat of the desktop app. It cannot answer or accept |

The app is not a general project-management suite. There are no teams, no assignees, no due dates, no sprints and no integrations with design tools.

## 3. The workflow from start to finish

1. **Connect once.** The owner adds the app's MCP endpoint (`/mcp`) to Claude: as a custom connector in claude.ai, or as an MCP server named `pm` in the Claude Code CLI.
2. **Start the loop.** In a repository, the owner runs `/pm:work` in Claude Code. Claude calls `register_project` with the name of the repository's root folder. That creates the **project**. Projects are created only this way, or by a runner that serves the repository (section 22); the UI has no "new project" button.
3. **Write a task.** In the project, the owner creates an issue or a feature. It can be saved as a **draft** (only the owner sees it) or **sent to Claude** (it becomes *queued*).
4. **Claude plans.** Claude calls `claim_task`, reads the task and its screenshots, studies the code without changing it, and calls `submit_plan` with a plan and questions. The task now waits for the owner.
5. **The owner reviews.** They read the plan, answer each question and may add comments. Then one of two replies:
   - **Request changes**: Claude gets the answers and comments, revises, and submits revision 2 with a summary of what changed. This can repeat.
   - **Accept plan**: allowed only when every question has an answer.
6. **Claude builds.** Claude calls `start_implementation`, which returns the **brief** (the accepted plan, every answer, the owner's messages). It reports milestones with `report_progress`.
7. **Claude hands in.** `submit_for_review` with a summary and usually a list of **test steps**.
8. **The owner tests.** They mark each step as works, doesn't work, or skip. Then: **Mark done**, or **Send results to Claude** (which sends the task back to planning for a fix), or **Ask Claude to check** the results.
9. **Meanwhile**, Claude does not wait on a plan under review. It goes back to `wait_for_activity` and plans other tasks.

After about 25 minutes with nothing to do, Claude stops. The owner runs `/pm:work` again to resume. With a runner (section 22) nobody runs `/pm:work`: the runner starts Claude for each step by itself.

## 4. Tasks and statuses

### 4.1 What a task holds

- **Kind**: `issue` (a small fix or a question) or `feature` (bigger work).
- **Title** and **body** (Markdown). By convention a title starts with its area and a colon, for example `Chart: crosshair sync`. The UI's area filter reads that prefix.
- **Images**: PNG, JPEG, GIF or WebP, at most 10 MB each.
- **Status** (below) and a **released** flag (whether the owner has sent it to Claude).
- **Tags**, **priority**, an optional **hold**.
- **Plan revisions**, each with questions and answers.
- **Comments** from the owner, and the **messages** that carried them to Claude.
- **Progress** entries from Claude: progress notes, the review summary, and notes on the task.
- **Test rounds**: steps from Claude, with the owner's results and screenshots.
- **Git context**: branch, worktree path, pull request URL, commit SHA, as Claude reported them.

Task numbers such as `#12` are global: one counter for all projects.

### 4.2 Statuses

| Internal name | Label in the UI | Meaning | Whose move |
|---|---|---|---|
| `draft`, not released | Draft | Only the owner sees it | Nobody |
| `draft`, released | Queued | Claude can claim it | Claude |
| `planning` | Claude is planning | Claude is writing or revising the plan | Claude |
| `waiting_for_me` | Waiting for you | A plan revision needs answers and a decision | Owner |
| `plan_accepted` | Plan accepted | Claude may start building | Claude |
| `in_progress` | In progress | Claude is building the accepted plan | Claude |
| `needs_review` | Needs review | Claude says it is finished | Owner |
| `needs_review` with open test steps | Ready to test | There is a checklist to work through | Owner |
| `needs_review` with an unanswered check request | Claude is checking | The owner asked Claude to check their results | Claude |
| `done` | Done | Finished | Nobody |
| `closed` | Closed | The owner dropped it ("won't do") | Nobody |

"Needs you" in the UI means: status `waiting_for_me` or `needs_review`, and no unanswered check request.

### 4.3 State machine

```
Claude: create_task                      -> draft, marked "by Claude", not released
Claude: create_task with test_steps      -> needs_review, marked "by Claude", tagged qa

draft           --owner: send to Claude-->            draft (released = queued)
draft (queued)  --Claude: claim_task-->               planning
planning        --Claude: submit_plan-->              waiting_for_me
waiting_for_me  --owner: request changes-->           planning
waiting_for_me  --owner: accept (all answered)-->     plan_accepted
plan_accepted   --Claude: start_implementation-->     in_progress
plan_accepted   --Claude: submit_plan (a change)-->   waiting_for_me
in_progress     --Claude: submit_plan (a change)-->   waiting_for_me
in_progress     --Claude: submit_for_review-->        needs_review
in_progress     --Claude: submit_for_review, when the owner allowed it,
                  with no test steps and no unsent comment-->  done
needs_review    --owner: mark done-->                 done
needs_review    --Claude: finish_check ok, when the owner allowed it-->  done
needs_review    --owner: request changes / send test results-->  planning
any but done    --owner: close-->                     closed
done            --owner: reopen-->                    needs_review
closed          --owner: reopen-->                    the status it had when closed
```

## 5. The rules the app enforces

All state changes live in one module (`server/domain/tasks.ts`). The browser's REST API and Claude's MCP tools both call it, so no rule can be enforced on one side and skipped on the other.

**Visibility**
- Claude sees a task only if the owner has sent it at least once, or if Claude filed it. The owner's own unsent drafts are never visible to Claude, not even after they are closed.

**Planning**
- `claim_task` works only on a queued draft. It is a single conditional database update, so two Claude sessions cannot both claim one task.
- `submit_plan` is refused while a plan is waiting for the owner (a waiting plan can never change silently), while the owner has a message Claude has not read, and, from revision 2 on, without a `changes` summary.
- Every `submit_plan` creates a new revision that needs acceptance again, even during implementation.
- Question numbers continue across revisions. "Q3" always means one question for the life of the task.

**Accepting and building**
- Accept is refused while any question of the open revision has no answer.
- `start_implementation` is the only path to `in_progress`. It needs an accepted revision whose questions all have sent answers, and no active hold.
- Calling `start_implementation` again on a task in progress is allowed: it re-reads the brief.

**Editing**
- A task's title, body, kind and images can change only while it is a draft. After Claude claims it, the owner adds a comment instead.
- Only drafts can be deleted. Other tasks are closed.
- Answers, comments, test results and screenshots are drafts until a message carries them. After that they are frozen.

**Replies (the outbox)**
- Every reply is built from the owner's draft answers, comments and test results.
- The preview returns the text and a hash of it (the first 16 hex characters of its SHA-256).
- Sending passes the hash back. The server rebuilds the text and refuses with HTTP 412 if it differs, then shows the new text.
- The stored text is exactly what Claude receives, between the lines `----- BEGIN MESSAGE FROM USER -----` and `----- END MESSAGE FROM USER -----`.
- Unsent answers, unsent comments and helper conversations are never part of anything Claude reads.

**Unread messages**
- Claude cannot miss a message. `submit_plan` and `submit_for_review` are refused while one is unread; `report_progress` returns unread messages in its reply; the brief includes messages sent after acceptance; a task with an unread message ranks first in Claude's work queue.
- `get_task` marks the owner's messages as read. `peek_tasks` does not.

**Closed tasks**
- Every Claude tool that does work (`claim_task`, `submit_plan`, `start_implementation`, `report_progress`, `submit_for_review`, `finish_check`) refuses a closed task. The refusal gives the owner's reason and tells Claude to stop.

**Done**
- Only the owner marks a task done, with two exceptions that the owner must switch on per task: "Claude may mark it done when it finishes", and "Claude may mark it done if everything looks right" on a check request.

## 6. Features in detail

### 6.1 Drafts and sending

- **Save as draft** keeps a task private. **Save and send to Claude** queues it.
- A queued draft can be held back again (un-sent) while it is still a draft.
- **Send all N to Claude** sends every draft in the current view.
- A one-line quick capture at the top of the list files a title-only draft.
- An unsaved new task is kept in the browser per project and restored after a reload. Screenshots are not kept.
- Claude can file tasks too (`create_task`). They arrive as drafts marked **by Claude**. The owner sends, edits, closes or deletes them like their own. Claude can read the drafts it filed but cannot plan them until the owner sends them.

### 6.2 Plans, questions and revisions

- A plan is Markdown. Each question may carry **options** and Claude's **recommendation**.
- **Use this** copies a recommendation into the answer box. One button fills every open question with Claude's recommendations. Each answer stays editable until sent.
- To ask Claude something about the plan, the owner writes the question as a comment and presses **Request changes**. Claude answers under **What changed** in the next revision and changes the plan only where needed.
- From revision 2 on, **Changes from revision N** shows a line-by-line diff against the previous revision.
- Revision states: `open` (waiting for the owner), `accepted`, `changes_requested`, `superseded`.

### 6.3 Message kinds

A message is what the owner sends to Claude. There are six kinds:

| Kind | Sent when | Effect on status |
|---|---|---|
| `revise` | Request changes on a waiting plan | `waiting_for_me` -> `planning` |
| `accept` | Accept plan | `waiting_for_me` -> `plan_accepted` |
| `note` | **Message Claude** while it plans or builds (`planning`, `plan_accepted`, `in_progress`) | None |
| `review_changes` | Request changes, or Send results, at review | `needs_review` -> `planning` |
| `check` | Ask Claude to check the results | None |
| `check_done` | The same, with "Claude may mark it done if everything looks right" | None (Claude's answer may set `done`) |

A `revise` needs at least one comment or one answer. A `note` needs a comment. A `review_changes` with test steps needs something worth sending: a failed or skipped step, a note, a screenshot or a comment. When every step passed and there is no comment, it is refused with "Everything passed. Mark it done…", so an all-green result never sends a task back to planning.

### 6.4 Testing with a checklist

- Claude gives test steps with `submit_for_review`, or files a standalone test with `create_task` plus `test_steps` (for something only the owner can check, such as a page on their phone). A standalone test skips the draft stage and goes straight to "Needs you", tagged QA.
- Each step has an **action** (what to do) and an **expected** result (what the owner should see).
- The owner marks each step **Works**, **Doesn't work** or **Skip**, and may add a note and screenshots (up to 10 per step).
- Results save as drafts. Claude sees nothing until the owner sends.
- The steps given with one hand-off form a **round**. Sending freezes the round. The next hand-off adds a new round; earlier rounds stay visible, read-only.
- In the message, failed and skipped steps appear in full with notes and screenshots; plainly passed steps appear only by number.

### 6.5 Ask Claude to check

- Available at review once every step is marked and none failed (a failed step goes through Send results instead). Without steps, it needs a comment.
- The task stays in `needs_review` but shows **Claude is checking** and leaves the owner's "Needs you" list.
- Claude must read the results with `get_task`, then call `finish_check` with `ok` (true or false) and a note. It must not change code for a check.
- The owner sees **Looks right** or **Found a problem** with the note. Only `ok: true` on a `check_done` request marks the task done.
- A second check is refused while the first is unanswered.

### 6.6 "Claude may mark it done when it finishes"

- A tick box in the Accept preview. It can also be changed on the task page while the task is `plan_accepted` or `in_progress`.
- With it on, `submit_for_review` marks the task done directly, but only if Claude gives no test steps and the owner has no unsent comment on the task.
- Claude learns about the setting from the brief, from `get_task`, and from the task's next-step text.
- Reopening a done task removes the permission.

### 6.7 Priority

- `high`, `normal` (default) or `low`. Changeable in any status. It never affects the flow.
- Claude takes higher priority first **within each stage** of its work (see 8.4). An accepted plan still comes before a queued draft, whatever their priorities.
- The owner's lists sort by priority, then newest first.
- Claude may set a priority when it files a task, and may change one with `set_priority` only when the owner asks or on a task it filed.

### 6.8 Hold

- A hold says: do not start building this task before a day (`not_before`, as `YYYY-MM-DD`, starting at 00:00 UTC), and/or before other tasks are done (`waits_for`, up to 20 task numbers from the same project).
- A hold stops **only the start of building**. Claude still plans the task and the owner still reviews the plan. `start_implementation` is refused and `wait_for_activity` does not hand the task out.
- It can be set while the task is `draft`, `planning`, `waiting_for_me` or `plan_accepted`, and cleared in any status.
- It ends by itself when the day has come and every task it waits for is `done`. A **closed** task is never done, so it keeps blocking until the owner changes the hold or reopens that task.
- Tasks cannot wait for each other in a circle; the app refuses and names the path.
- Setting a hold states the **whole** hold: anything left out is removed. Claude's `set_hold` requires both fields for this reason, and its reply names what the call removed.
- The owner may make a task wait for their own unsent draft. Claude then sees only that draft's number and status, must repeat the number to keep it, and cannot remove it.
- When building starts, the hold is deleted, so a later plan revision does not inherit it.
- Nothing fires when the day arrives: Claude's next `wait_for_activity` call (at most 110 seconds later) hands the task out.

### 6.9 Notes from Claude

- `add_note` puts a note on any task Claude can see, in any status, done and closed included.
- It changes no status and no plan, and marks none of the owner's messages as read.
- Typical uses: the task's text is out of date, the task can start now, the task belongs with `#12`.
- A note is not a question. Questions go in a plan; new work goes in `create_task`.
- The task's row shows a **Note** mark until the owner opens the task. A done or closed task with an unseen note stays visible in folded groups.
- Notes cannot be edited or deleted and send no notification.

### 6.10 Tags

A fixed set of labels that say what a task asks of the owner. They never change what Claude may do.

| Tag | Meaning |
|---|---|
| `question` | Needs the owner's decision |
| `qa` | The owner tests it |
| `bug` | Something is broken |
| `ops` | Servers, cloud, data, cleanup |
| `manual` | Only the owner can do it |

### 6.11 Related tasks

- The task page lists tasks it mentions (`#12` anywhere in its texts) and tasks that mention it, with their status.
- Mentions are found by scanning the project's texts each time; they are not stored.
- Not counted: mentions inside code or links, pull requests ("PR #13"), "step #2", "section #4", colours.
- Only tasks in the same project are listed.
- In the UI, `#8` in a plan, note or question is a link to that task.

### 6.12 Close and reopen

- **Close task…** drops a task in any status except Done, with an optional reason that Claude sees. A plan that was waiting becomes superseded.
- **Reopen task…** on a **closed** task returns it to the status it had when closed (a plan that was waiting waits again). Claude is told it was reopened and may work on it again.
- **Reopen task…** on a **done** task returns it to `needs_review`. The owner then writes what is wrong and presses Request changes, and Claude plans the fix.

### 6.13 Git context

- `start_implementation`, `report_progress` and `submit_for_review` accept optional `branch`, `worktree_path`, `pr_url` and `commit_sha`.
- Each call updates the fields it passes; the others keep their value.
- The values are validated before anything is written: a bad value refuses the whole call. `pr_url` must be an http(s) URL without credentials; `commit_sha` must be 7 to 64 hex characters.
- The task page shows the branch, a link to the pull request, the commit and the worktree.

### 6.14 Whose turn, and is Claude there

- The list, the board and the task page show when Claude last called for the project:
  - "Claude is connected" when the last call was within 3 minutes;
  - "Claude's last call: 12 min ago" otherwise;
  - after 30 minutes with tasks waiting for Claude, a hint to run `/pm:work` again.
- This works because a working Claude calls at least every two minutes (`wait_for_activity` returns after 110 seconds at most).

## 7. The web UI

A single-page React app with hash routes.

| Route | Page |
|---|---|
| `#/` | **Needs you**: every task that waits for the owner, from all projects, grouped by project. With no projects yet, a welcome page with the connection steps |
| `#/p/<project>` | The project's tasks, as a **List** or a **Board** |
| `#/p/<project>/new/<issue or feature>` | New task form |
| `#/t/<id>` | Task page |
| `#/t/<id>/edit` | Edit a draft |
| `#/problems` | Problems page |

**Top bar**: the app name, **Needs you** with a count, one link per project with its count, **Problems** with a red count of open errors, the **Notify me** switch, and **Sign out** in hosted mode.

**List view**: five groups, by whose turn it is: **Needs you**, **With Claude**, **Drafts**, **Done** and **Closed**. It has a search (title words or `#12`), filters (issue or feature, one tag, the area), the 5 most recent done tasks with "Show all", and a folded Closed group. Keyboard: `c` opens a new task, `/` jumps to the search.

**Board view**: one column per stage: **Draft**, **Planning** (queued or being planned), **Plan for you**, **In progress** (accepted or being built), **Review**, **Done**, and **Closed** on request. The columns that wait for the owner are highlighted.

**Task page** sections: the title with a line that says what the task needs; tags, priority, hold and the auto-done box; **Description**; **Notes from Claude**; **What Claude did** (the review summary); **Claude checked your results**; **Plan** (revision tabs, What changed, Questions from Claude); **Test it** (the checklist); **Progress from Claude**; **Related tasks**; **What Claude sees** (the full text Claude gets); **Sent to Claude** (every message, and when Claude read it); and the **Reply to Claude** panel with the action buttons.

**Other UI behaviour**
- Every reply button first shows the exact text Claude will receive.
- After a reply, the panel links the next task that needs the owner.
- An ⓘ icon beside a button or tick box explains what it does.
- On a phone, the main actions stay in a bar at the bottom.
- Screenshots open in an in-page viewer with Previous and Next.
- Pages update live through a server-sent event stream. When it drops, the page keeps what was typed and shows "Reconnecting…".
- The count of tasks that need the owner is in the tab title, and the tab icon gets an amber dot.
- The browser remembers: the last project, List or Board, the helper model, the Notify choice, and an unsaved new task per project (all in `localStorage`); and the search and filters per project (in `sessionStorage`).

## 8. Claude's side: the MCP server

### 8.1 Connection

- Endpoint: `POST /mcp`, stateless Streamable HTTP. Each request gets a fresh server and transport. `GET` and `DELETE` answer 405.
- Server name: `pm`. It sends standing instructions (13 rules) to every connected client. They repeat the rules in section 5 from Claude's point of view.
- The server offers one MCP **prompt**, `work`, with the loop instructions (8.5).
- A separate Claude Code **plugin**, also named `pm`, provides the command `/pm:work` with the same text. The plugin has no tools and never contacts the app. It exists because Claude Code names an MCP prompt after the connection, so the prompt's name differs per setup (`/mcp__pm__work`, or `/mcp__claude_ai_<connector name>__work`), while `/pm:work` is always the same.

### 8.2 The 16 tools

A refusal comes back as a tool error whose text starts with `Refused:`.

| Tool | Inputs | What it does |
|---|---|---|
| `register_project` | `name` | Creates or finds the project. Its reply lists every tool of the server, so a session with an old tool list knows to reconnect |
| `list_tasks` | `project`, `status?` | Lists visible tasks, each with the next allowed step |
| `peek_tasks` | `project`, `task_ids?` (max 50), `status?` | A short read-only view. Changes nothing and leaves messages unread |
| `get_task` | `task_id` | Full context of one task, with images. Marks the owner's messages as read |
| `create_task` | `project`, `kind`, `title`, `body?`, `tags?`, `priority?`, `test_steps?` | Files a draft that waits for the owner. With `test_steps`, files a test that goes straight to the owner |
| `tag_task` | `task_id`, `tags` | Replaces the tags |
| `set_priority` | `task_id`, `priority` | Sets high, normal or low |
| `add_note` | `task_id`, `note` | Adds a note; changes nothing else |
| `set_hold` | `task_id`, `not_before` (day or null), `waits_for` (list) | States the whole hold; `null` with `[]` clears it |
| `claim_task` | `task_id` | Queued draft -> planning. Returns the full task context |
| `submit_plan` | `task_id`, `plan`, `questions[]` (`text`, `options?`, `recommendation?`), `changes?` | New plan revision -> waiting for the owner |
| `start_implementation` | `task_id`, Git fields | Plan accepted -> in progress. Returns the brief |
| `report_progress` | `task_id`, `note`, Git fields | Adds a progress note. The reply carries unread messages and other tasks that need Claude |
| `submit_for_review` | `task_id`, `summary`, `test_steps?`, Git fields | In progress -> needs review (or done, when allowed) |
| `finish_check` | `task_id`, `ok`, `note` | Answers a check request |
| `wait_for_activity` | `project`, `timeout_seconds` (1 to 110, default 100) | Returns the tasks that need Claude, or waits for a change |

`peek_tasks` shows per task: status and how long it has had it, priority, hold, the first 400 characters of the description, the latest plan's revision, state and first 600 characters, the questions waiting for the owner, Claude's latest note, the number of unread messages, and the next step.

### 8.3 New tools and old sessions

A Claude session reads the tool list once, when it connects. After the server gets a new tool, an already connected session lacks it. `register_project` therefore names all tools and tells Claude to ask the owner to reconnect (in Claude Code: `/mcp`) if one is missing.

### 8.4 The order of Claude's work

`wait_for_activity` returns immediately when something needs Claude. Otherwise it waits until a change happens in the project or the timeout passes. Items are ordered by stage, then priority (high first), then task number:

1. The owner's feedback to read: a task in planning, in progress, or accepted-but-on-hold with an unread message; and check requests.
2. Accepted plans to start (not on hold).
3. Tasks in progress.
4. Plans still to write.
5. Queued drafts to claim.

The 110-second cap exists because Claude Code cuts off silent HTTP tool calls after 5 minutes and moves calls longer than 2 minutes to the background. So the loop calls it again and again.

### 8.5 The work loop (`/pm:work`)

1. Call `register_project` with the git root folder's name.
2. Loop: call `wait_for_activity` and handle the first item.
   - Feedback: `get_task`, then `submit_plan` with the revision and a `changes` summary.
   - Plan accepted: `start_implementation`, build exactly that plan, `report_progress` at milestones, then `submit_for_review`.
   - Queued draft: `claim_task`, investigate without editing, `submit_plan`.
3. After submitting a plan, do not wait on it. Plan other tasks.
4. Never build before `start_implementation` succeeds. Never change a waiting plan.
5. If an accepted plan must change midway, submit a new revision and stop until it is accepted.
6. After 15 empty waits in a row (about 25 minutes), stop and tell the owner to run `/pm:work` again.

## 9. The texts Claude reads

One module (`server/domain/render.ts`) builds every text Claude receives. The UI's previews call the same functions, so what the owner sees and what Claude gets are the same bytes.

**The task view (`get_task`, `claim_task`)**, in this order:
- `# Task #<id> [<kind>] <title>`, then project, status, priority, tags, hold, and the tasks that wait for this one.
- Lines for "closed by the user", "the user reopened this task", and "you marked this done", when they apply.
- `## Description`.
- `## Git`, as Claude reported it.
- `## Images` and `## Screenshots the user sent`, with paths on the server's disk.
- `## History (oldest first)`: plan revisions with their questions, the owner's messages word for word, Claude's progress notes and summaries, its checks, and the test steps it gave.
- `## Next step`: one instruction for the current status.

Up to 8 images are attached inline, each at most 4 MB; the newest message's screenshots come first, then the task's images, then older screenshots. The rest are listed by path.

**The brief (`start_implementation`)**: the task description, the accepted plan, every question with the owner's sent answer (across all revisions), the acceptance message word for word, messages sent since acceptance, and a reminder to report the Git context.

**Messages** begin with a line for their kind, for example "Feedback on plan revision 2." or "Plan revision 2 is ACCEPTED. You may now call start_implementation.", followed by `## Answers to your questions`, `## Comments`, `## Not answered yet` or `## Test results (round N)`.

## 10. The REST API for the browser

All under `/api`, JSON unless noted. Errors are `{ "error": code, "message": text }` with status 404 (`not_found`), 400 (`invalid_input`), 409 (`invalid_state`) or 412 (`conflict`: the preview changed).

| Method and path | Purpose |
|---|---|
| `GET /config` | `{ publicMode, mcpUrl }` |
| `GET /projects` | Projects with task count, needs-you count, Claude's last call and the project's runner |
| `GET /needs-you` | Every task that waits for the owner |
| `GET /projects/:name/tasks` | Task summaries of a project |
| `POST /tasks` | Create a task |
| `POST /tasks/release` | Send several drafts at once |
| `GET /tasks/:id` | Full detail plus related tasks (`?related=0` leaves those out) |
| `PATCH /tasks/:id`, `DELETE /tasks/:id` | Edit or delete a draft |
| `POST /tasks/:id/release` | Send to Claude, or hold back |
| `PUT /tasks/:id/priority`, `/tags`, `/hold`, `/auto-done` | Set each of those |
| `POST /tasks/:id/close`, `/reopen`, `/done` | Close, reopen, mark done |
| `POST /tasks/:id/notes/seen` | The owner has seen Claude's notes |
| `POST /tasks/:id/attachments`, `GET /attachments/:id/file`, `DELETE /attachments/:id` | Task images (raw body upload, file name in `X-Filename`) |
| `PUT /questions/:id/answer` | Save a draft answer |
| `POST /tasks/:id/comments`, `PATCH /comments/:id`, `DELETE /comments/:id` | Draft comments |
| `PUT /test-steps/:id/result` | Save a draft test result |
| `POST /test-steps/:id/images`, `POST /comments/:id/images`, `GET /reply-images/:id/file`, `DELETE /reply-images/:id` | Screenshots on steps and comments |
| `GET /tasks/:id/preview?kind=…` | The reply's text, hash and blockers |
| `POST /tasks/:id/send` | Send the reply (`kind`, `hash`, `auto_done?`) |
| `GET /tasks/:id/claude-view` | What Claude sees |
| `PUT /tasks/:id/execution`, `POST /tasks/:id/runtime/retry`, `GET /tasks/:id/runner-prompt` | Who runs the task (profile, model, effort); try again after the runner gave up; the text the runner gives the agent |
| `GET /helper/models`, `POST /tasks/:id/helper` | The helper |
| `GET /events` | Server-sent events for live updates |
| `GET /problems`, `/problems/summary`, `POST /problems/report`, `/problems/:id/resolve`, `/problems/:id/reopen`, `/problems/resolve-all`, `/problems/:id/task` | Problems page |
| `GET /push/key`, `POST /push/subscribe`, `POST /push/unsubscribe` | Notifications |

Outside `/api`: `GET /healthz` (always open), `POST /mcp`, the runner's five routes under `/runner` (section 22), and in hosted mode `/login`, `/logout`, `/oauth/approve` and the standard OAuth endpoints.

## 11. Architecture and code layout

**Stack**
- **Server**: Node.js 24 or later, Express 5, TypeScript run directly by Node (type stripping, no build step for the server), SQLite through Node's built-in `node:sqlite`.
- **MCP**: `@modelcontextprotocol/sdk`, with Zod schemas for tool inputs.
- **Web**: React 19, built with Vite 8. No router library and no state library. Markdown through `react-markdown` with `remark-gfm`. One stylesheet.
- **Helper**: the Vercel AI SDK (`ai`) with the OpenRouter provider.
- **Push**: written on Node's own crypto, no library.
- The web code imports its types straight from the server's `domain/types.ts`.

**One process** serves everything: the UI's static files, `/api`, `/mcp` and the sign-in pages.

**Live updates**: the domain emits a `change` event (task id, project id) on every state change. The event stream `/api/events` forwards it to browsers; `wait_for_activity` wakes on it; the push watcher listens to it.

| Path | Contents |
|---|---|
| `server/index.ts` | Reads the environment, starts the server, handles crashes and clean stops |
| `server/app.ts` | Builds the Express app: security headers, host and origin checks, routes, static files |
| `server/db.ts` | The SQLite schema |
| `server/domain/tasks.ts` | Every state change and its guards (about 1,900 lines) |
| `server/domain/render.ts` | Every text Claude receives |
| `server/domain/types.ts` | Shared types |
| `server/domain/refs.ts` | The rule for `#N` task mentions, shared by server and web |
| `server/domain/ask.ts` | Short texts such as "Read the plan", shared by the home page and notifications |
| `server/mcp.ts` | The MCP tools, the standing instructions and the `work` prompt |
| `server/api.ts` | The REST API |
| `server/runnerApi.ts` | The runner's routes |
| `server/auth.ts` | Hosted mode: owner login and OAuth |
| `server/helper.ts`, `server/helperModels.ts` | The helper and its model list |
| `server/problems.ts` | The Problems page's storage and hooks |
| `server/push.ts`, `server/publicPost.ts` | Web Push, and the outbound request that only reaches public addresses |
| `web/src/` | The React UI: `pages/`, `components/`, and small pure modules with tests |
| `web/public/` | The service worker, the web app manifest and the icons |
| `plugin/` | The `pm` Claude Code plugin (`commands/work.md` is `/pm:work`) |
| `runner/` | The runner: TypeScript run directly by Node, with no dependency of its own |
| `apps/macos/` | The runner's menu bar app, a Swift package |
| `.claude-plugin/marketplace.json` | Makes the repository the plugin's marketplace, named `plan-desk` |
| `deploy/vm/` | The deploy script and the Caddy site for the server |
| `.github/workflows/deploy.yml` | CI and deploy |
| `tests/` | About 40 test files |
| `docs/design.md` | Design notes: the rules in more detail |
| `docs/superpowers/` | Past design specs and implementation plans, one pair per feature |
| `PROMPT` | The original brief the first version was built from |

## 12. Data model

One SQLite file (`pm.db`, WAL mode) plus an `uploads/` folder, both in the data directory. The schema only ever adds tables (`CREATE TABLE IF NOT EXISTS`), so existing databases need no migration. Timestamps are ISO 8601 strings in UTC.

| Table | Holds |
|---|---|
| `projects` | Name (unique) |
| `tasks` | Project, kind, title, body, status, released flag |
| `attachments` | Images on a task |
| `revisions` | Plan revisions: number, plan, changes, state |
| `questions` | Questions of a revision: number, text, options, recommendation |
| `answers` | One per question, with the message that sent it |
| `comments` | The owner's comments, with the message that sent them |
| `messages` | What the owner sent: kind, body, when Claude read it (`delivered_at`) |
| `progress` | Claude's entries: `note`, `review_summary`, `task_note` |
| `test_steps`, `test_results` | Checklist steps per round, and the owner's result per step |
| `reply_images` | Screenshots on a test step or a comment |
| `check_answers`, `check_dropped` | Claude's answers to check requests; requests that a reopening dropped |
| `task_tags`, `task_priority` | Tags; priority when not normal |
| `task_not_before`, `task_waits_for` | The two parts of a hold |
| `task_git` | Git context |
| `tasks_by_claude` | Which tasks Claude filed |
| `task_closed`, `task_closed_from`, `task_reopened` | Close reason, the status before closing, the last reopening |
| `task_auto_done` | "Claude may mark it done", and when it was used |
| `task_notes_seen` | The newest note of Claude's that the owner has seen |
| `task_execution_config` | Who runs a task: profile, model, effort (a row only while something is set) |
| `task_runtime` | The runner's last report on a task: state, session, attempts, why |
| `runners` | Each runner's last hello |
| `oauth_refresh_grace` | Refresh tokens that were just exchanged and stay usable for 60 seconds |
| `oauth_clients`, `oauth_codes`, `oauth_tokens`, `owner_sessions` | Hosted mode sign-in (secrets stored as SHA-256 hashes) |
| `problems` | One row per kind of error or warning |
| `push_subscriptions` | Browsers that switched Notify me on |
| `app_meta` | Key-value: the push key pair, Claude's last call, the running marker |

## 13. Sign-in and security

**Local mode** (no `PM_PUBLIC_URL`): the server listens on 127.0.0.1 only, refuses other host names and cross-site requests, and has no login.

**Hosted mode** (`PM_PUBLIC_URL` and `PM_OWNER_PASSWORD` set):
- **Browser**: a login page checks the owner password and sets an HttpOnly, SameSite=Lax session cookie that lasts 30 days.
- **MCP clients**: OAuth 2.1 with dynamic client registration and PKCE. The owner approves each new client once by typing the owner password on a consent page. Access tokens last 1 hour; refresh tokens last 90 days and rotate on use. An exchanged refresh token stays usable for 60 seconds, or until the new token is first used, so an answer lost on the network does not sign a client out; a second use is recorded on the Problems page.
- **The runner**: the same OAuth, with a scope named `runner` that only the runner asks for. A runner's token opens `/runner` and is refused on `/mcp`; a Claude session's token is refused on `/runner`; neither opens `/api`.
- **Wrong passwords**: after 10 failures in 15 minutes, a client (by IPv4 address or IPv6 /64) is locked out. Each failure answers after a short delay.
- Only the public host name (and localhost, for health checks) is accepted.
- Open without sign-in: `/healthz`, and the files a phone fetches to install the app (the manifest, the service worker, three icons).
- No page may be framed. Writes from another origin are refused.

**Never stored or logged**: passwords, tokens, cookies, request bodies. Codes, tokens and session ids are stored only as hashes.

## 14. Notifications

- The app is an installable web app (PWA). On iPhone and iPad (iOS 16.4 or later) it must be added to the Home Screen from Safari before it can notify.
- **Notify me** is a per-browser switch. With it on, the browser gets a Web Push notification when a task **starts** to need the owner, even with the app closed.
- One new task is named ("Read the plan: #12 Fix the login button (shop)") and a click opens it. Several at once are counted and a click opens the home page. A newer notification replaces the older one.
- Not notified: the owner's own moves, what was already waiting when the switch went on, and Claude's notes.
- Switching on sends a first notification at once, as a test.
- The 20 most recently subscribed browsers are kept.
- Changes within 400 ms are combined into one push.
- The message is encrypted for that browser (RFC 8291), signed with the server's own key pair (VAPID, RFC 8292), and sent to the browser maker's push service. The outbound request connects only to public internet addresses.
- Without push support, a desktop browser still shows a notification while a Plan desk tab is open in the background.

## 15. The Problems page

It lists what went wrong, so the owner can fix it or turn it into a task.

| Source | Errors | Warnings |
|---|---|---|
| Server | A failed request, a crash, a file missing on disk | A refused action, invalid JSON, a restart after a crash, a failed push |
| Claude | A tool that failed | A refused tool call (for example `start_implementation` before acceptance) |
| Helper | The call to OpenRouter failed | The helper is not set up |
| Sign-in | | A wrong password, a lockout, a refused connector sign-in |
| Browser | A crash in the web app | Notify me could not be switched on |
| Runner | The runner gave up on a step | A run that ended before its session started; a hand-in that nothing checked |

- Problems are grouped by source, level, place and the first line of the message with digits replaced by `#`. A repeat raises the count.
- **Resolve** hides a row until it happens again; then it returns marked **Came back**.
- **Make it a task** files a private draft issue tagged Bug with the details.
- The page also shows when Claude's last call reached the server, and whether the last attempt was refused because the sign-in expired.
- API keys and bearer tokens in messages are replaced with `[redacted]`.
- At most 500 rows are kept; resolved rows are deleted after 30 days.

## 16. The helper

- A model reached through OpenRouter (`OPENROUTER_API_KEY`). Without the key the app runs normally and the helper says what is missing.
- It gets the task exactly as Claude sees it, the owner's unsent drafts (answers, comments, test results), up to 8 screenshots, and the recent conversation (the last 12 turns).
- Three modes: **explain** (a question or a section), **suggest** (draft an answer to a question), **ask** (a free question).
- Five sections: the description, the plan, the progress, the test steps, Claude's check.
- **Use as my answer** copies a suggestion into the answer box, where it can still be edited. Nothing the helper writes is sent anywhere by itself.
- The model is picked in the panel and remembered per browser. The default is Claude Haiku 5.5; `PM_HELPER_MODEL` changes it. The list (Claude Haiku, Sonnet and Opus 5.5, GPT-6.1 Sol, Gemini 4 Argon, Grok 4.7) lives in `server/helperModels.ts`.
- Each reply shows the model, the tokens and the cost.
- Cancelling or closing the panel aborts the request.

## 17. Running, configuration and deploy

**Local**

```sh
npm install
npm start        # builds the UI and serves http://127.0.0.1:4317
npm run dev      # the same port with hot reload, for UI work
claude mcp add --transport http --scope user pm http://127.0.0.1:4317/mcp
```

Data lives in `data/` (the database and the uploads). Deleting that folder starts fresh.

**Hosted: connecting Claude**
- claude.ai: Settings -> Connectors -> Add custom connector, with the URL `https://pm-34-7-55-228.sslip.io/mcp`.
- Claude Code CLI: `claude mcp add --transport http --scope user pm https://pm-34-7-55-228.sslip.io/mcp`, then `/mcp` and Authenticate.
- Use one or the other. With both, Claude gets every tool twice.
- The plugin: `/plugin install pm --marketplace leonkamerlinn/product-manager-for-ai`, once per Claude Code settings folder.

**Environment variables**

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 4317 | Port |
| `PM_HOST` | 127.0.0.1 | Listen address |
| `PM_DATA_DIR` | `data/` | Database and uploads |
| `PM_PUBLIC_URL` | unset | Turns on hosted mode |
| `PM_OWNER_PASSWORD` | unset | Required in hosted mode, at least 12 characters |
| `OPENROUTER_API_KEY` | unset | The helper |
| `PM_HELPER_MODEL` | `claude-haiku-5.5` | The helper's default model |
| `PM_PUSH_CONTACT` | the public URL | Contact given to push services (`mailto:` or `https:`) |

**Deploy**
- A GitHub Actions workflow runs on every push and pull request: typecheck, tests, build. Pull requests stop there.
- On `main` it then builds a Docker image (Node 24 slim, two stages), pushes it to a container registry on Google Cloud, and replaces the `pm-app` container on a shared virtual machine.
- GitHub signs in to Google Cloud with Workload Identity Federation (no stored keys) and reaches the machine over an IAP SSH tunnel.
- The machine is shared with two other apps. A Caddy reverse proxy owned by one of them terminates HTTPS; Plan desk only adds its own site file through that app's script.
- The container runs with a read-only root filesystem, no Linux capabilities, 384 MB of memory, and no published ports. Caddy reaches it on an internal Docker network; a second network gives it outbound access.
- Secrets (the OpenRouter key and the owner password) come from the cloud's secret manager at deploy time.
- Data lives in a directory on the machine and survives deploys.
- A container that does not become healthy within 90 seconds is rolled back to the previous image. The workflow ends by checking the public `/healthz`.

## 18. Development conventions

```sh
npm test            # domain rules and end-to-end flows over HTTP and MCP (Node's test runner)
npm run typecheck
```

- **One source of truth**: a new rule goes in `server/domain/tasks.ts`, never only in the API or only in MCP.
- **One renderer**: any text Claude reads is built in `server/domain/render.ts`, so the UI preview stays identical.
- **New data gets a new table**, so old databases keep working without a migration.
- **The work prompt exists twice** and must match: `workPrompt()` in `server/mcp.ts` and `plugin/commands/work.md`. A test fails when they differ. After a change, the plugin's version is bumped.
- **Recording a problem never throws**, so it cannot change the answer the owner or Claude gets.
- The UI text behind every ⓘ icon is in `web/src/components/Explanations.tsx`.
- Features were designed and planned in documents under `docs/superpowers/` before being built.

## 19. Limits and numbers

| What | Limit |
|---|---|
| Image | 10 MB; PNG, JPEG, GIF or WebP |
| Screenshots per test step or comment | 10 |
| Images sent inline to Claude or to the helper | 8, each at most 4 MB |
| Test steps per round | 1 to 30, each text at most 4,000 characters |
| Note (Claude's note on a task, or a test result's note) | 5,000 characters |
| Close reason | 2,000 characters |
| Project name | 200 characters |
| Tasks a hold can wait for | 20 |
| Tasks in one `peek_tasks` | 50 |
| `wait_for_activity` | 100 seconds by default, 110 at most |
| JSON request body | 2 MB |
| Helper | 120 second timeout, 2,000 output tokens, last 12 turns of conversation |
| Push subscriptions kept | 20 |
| Problems kept | 500 groups; resolved ones for 30 days |
| Browser problem reports | 20 a minute |
| Session cookie | 30 days |
| OAuth access token, refresh token, authorization code | 1 hour, 90 days, 5 minutes |
| Lockout | 10 wrong passwords in 15 minutes |
| "Claude is connected" | Last call within 3 minutes; warning after 30 |
| A runner is connected | Last hello within 90 seconds; it says hello every 30 |
| Runner: agents at once, attempts per step, longest run | 2 by default, 3, 120 minutes by default |

## 20. What is not built

- Video attachments.
- Comments tied to specific lines of a plan.
- Editing a task's text after Claude has claimed it (the owner adds a comment instead).
- More than one user.
- A way to create a project from the UI.
- Any integration with issue trackers or design tools.
- Running a task in the cloud, and agents other than Claude Code on the runner.

## 21. Glossary

| Term | Meaning |
|---|---|
| **Plan desk** | The app's product name. The repository is `product-manager-for-ai` |
| **Project** | One repository's tasks, named after the repository's root folder |
| **Task** | An issue or a feature |
| **Draft** | A task that has not been claimed. Unsent: private. Sent: queued |
| **Released / queued** | The owner sent the draft to Claude |
| **Revision** | One version of a task's plan |
| **Message** | What the owner sends to Claude: a reply built from answers, comments and test results |
| **Brief** | The text `start_implementation` returns: the accepted plan with all answers |
| **Round** | The test steps given with one hand-off |
| **Check** | The owner's request that Claude look at their test results |
| **Auto-done** | "Claude may mark it done when it finishes" |
| **Hold** | Building may not start before a day, or before other tasks are done |
| **Note** | Claude's remark on a task, outside the flow (`add_note`). Not to be confused with the message kind `note`, which is the owner's message to Claude |
| **Needs you** | Tasks waiting for the owner; also the home page |
| **Helper** | The in-app model that explains and suggests, with no write access |
| **MCP** | Model Context Protocol, the way Claude calls the app's tools |
| **`/pm:work`** | The Claude Code command that starts the work loop |
| **Public mode** | The hosted setup, with owner login and OAuth |
| **Runner** | The program on the owner's Mac that starts Claude Code for each step of a task |
| **Profile** | One Claude account on the runner's Mac (`claude`, `claude2`), or `manual` for "the owner runs it by hand" |
| **Run by** | The task page's choice of profile; with model and effort, a task's execution settings |
| **Gate** | The check the runner attaches to `submit_for_review` |

## 22. The runner

The runner is an optional program on the owner's Mac. It does what the owner otherwise does with `/pm:work` in a terminal: when a task needs Claude, it starts Claude Code for that one step. A queued draft gets planned, an accepted plan gets built, feedback gets read, with nobody at the Mac.

**What does not change**
- The two promises. The sessions the runner starts work through the same 16 MCP tools, so every rule in section 5 applies to them. The task page shows the exact text the runner gives the agent (**What the runner tells the agent**), and the runner adds nothing to it.
- The work loop (`/pm:work`) and its text. The standing instructions gained one rule, 13: a session the runner started works only on the task its prompt names and never calls `wait_for_activity`.
- Only the owner merges. The runner and its agents never merge a pull request, and the runner never deletes a branch. The agent is told so, and each run's settings refuse `gh pr merge`; branch protection on GitHub is the guarantee against every other way.

**Whose task it is**
- A task is the runner's when a connected runner serves its project, its **Run by** is not "Me by hand", and one of these holds: it is a queued draft, a runner has run it before, or the owner picked a profile for it.
- A task that a `/pm:work` session already started stays by hand until the owner sets **Run by**.
- `wait_for_activity` leaves the runner's tasks out, so a terminal session and the runner never build the same task. With no runner connected, nothing changes.

**On the task page** (once a runner has served the project)
- **Run by** (Runner's default, `claude`, `claude2`, Me by hand), **Model** (`fable`, `opus`, `sonnet`, `haiku`) and **Effort** (`low`, `medium`, `high`, `xhigh`, `max`).
- A tag **Running on <host>** while an agent works on the task; the same tag on list rows and board cards.
- When the runner gave up: the last error and a **Try again** button. When the task waits for another task's pull request: a line that says so.
- The project line says "A runner on mac-mini serves this project (1 of 2 running)." or "The runner on mac-mini was last seen 12 min ago."

**How a run goes**
1. The runner says hello every 30 seconds, keeps one event stream open, and reads its queue (`GET /runner/queue`) on every event, on every reconnect and every 60 seconds.
2. The queue lists the runner's tasks in the order of section 8.4. Each item names its step with a key (`claim`, `plan:…`, `msg:…`, `start:…`, `build:…`, `check:…`) and carries the prompt to use.
3. For each item, up to `max_active_tasks`, the runner makes sure the task has a git worktree (`~/.plandesk/worktrees/<project>/task-<id>`, branch `pm/<id>-<title>`, cut from the remote's default branch), then starts `claude -p` in it with the prompt.
4. When the run ends, the runner reads the queue again. The step is done when its key is gone; what the CLI printed is never the answer. A step still open was a failed attempt: it is tried again after 15 seconds, three attempts in all, then the runner gives up and files a Problem.
5. A profile at its usage limit hands its tasks to the other profile, in the same session. That does not count as a failed attempt.
6. What is not the task's fault uses no attempt either. A run that could not start (the remote can't be reached) is tried again after 5 minutes. A profile that is signed out of Claude, or has no connection to Plan desk, is set aside with one warning that says how to put it right, and is tried again later (signed out: every 5 minutes; no connection: 5 minutes, then less often, up to an hour).

**Handing in**
- A project hands in by **pull request** when its repository has a GitHub remote, otherwise on a **branch** that stays on the Mac.
- The runner attaches a check (the gate) to `submit_for_review`. The call is refused, with what to fix, until: the worktree is on the task's own branch and everything is committed; the branch contains the tip of the default branch; the repository's test command passes; and, for a pull request, what was pushed is what was tested and the call names the pull request.
- A task whose hold waits for another task starts building only once that task's pull request is merged.

**On the Mac**
- Commands (`npm run runner -- <command>`): `run`, `login`, `add <path>`, `doctor`, `install`, `uninstall`, `status`, `retry <task>`.
- Files in `~/.plandesk/`: `config.json` (the server's address, `max_active_tasks`, `default_profile`, `paused`, `run_timeout_minutes`, the profiles, the repositories), `credentials.json` (the sign-in, readable only by the user), `status.json` (what the runner does now), `logs/`, `worktrees/`, `locks/`.
- `install` makes a LaunchAgent, so the runner starts at login and again if it stops. While it runs it keeps the Mac awake.
- A permission mode per profile, `auto` by default. `bypassPermissions` is never a default.
- A menu bar app (`apps/macos/`, built with `apps/macos/scripts/bundle.sh`) shows the connection, the running tasks, how many wait, each profile's health and the last problem, with Pause, Sign in, Add repository, Maximum tasks at once and Start at login. It never talks to Plan desk: it reads `status.json`, edits `config.json` and runs the runner's commands.

**Sign-in**: in hosted mode the runner signs in once in a browser (`login`), approved with the owner password. Its token carries the scope `runner` (section 13). Local mode needs no sign-in.

**Not built**: running a task in the cloud, agents other than Claude Code, more than one runner sharing a project (the one with the lower id gets all of its tasks).
