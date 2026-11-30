# Claude files tasks as drafts (design, 2026-11-30)

## Why

Claude sessions find work worth tracking (open questions, unfinished items, follow-ups), but the MCP tools can only claim, plan and build tasks the user created. In a `refactor-handoff` session Claude collected 25 such items and could only write them to a Markdown file for the user to paste one by one. The app should let Claude file them directly, while the user keeps deciding what Claude works on.

## Goals

- A new MCP tool, `create_task(project, kind, title, body)`, that files one task.
- The task lands as a draft the user hasn't sent: Claude can't claim or plan it until the user presses **Send to Claude**.
- The UI marks it as written by Claude, in the task list and on the task page.
- The user edits, deletes or sends it like any other draft.

## Non-goals

- Screenshots through MCP.
- Claude releasing, editing or deleting tasks.
- A bulk tool: one call per task is fine for 25 items.

## Anti-goals

- Claude starting work on its own ideas without the user.
- The user's own unsent drafts becoming visible to Claude.

## Approaches

1. **Draft held for the user (picked by the user).** It fits the app's rule that nothing runs until the user says so, and costs the user one click per task.
2. **Straight into Claude's queue.** Faster, but Claude would plan its own ideas without the user ever deciding. Rejected.
3. **No tool:** Claude writes a file to paste, or fills in the web page through a browser. That's what happens today: 25 pastes by hand, or the owner password in an automated browser.

## Decided by the user

- Claude's tasks are drafts the user must send.
- They are labeled as Claude's.
- This ships before the logging work.

## My calls

- **Claude sees the drafts it filed**, read-only: `list_tasks` lists them with a next step saying they wait for the user to send them, and `get_task` reads them. A second run then doesn't file duplicates. The user's own unsent drafts stay invisible, as today. `claim_task` still refuses any unsent draft.
- **`create_task` returns the new task's id** and says it waits for the user.
- **Storage follows `task_git`:** a separate table that records which tasks Claude filed, so existing databases need no migration.
- **The project must be registered**, like every other tool (`register_project` comes first in the work loop anyway).
- **Title and body follow the UI's rules** (`requireText` for the title, Markdown body).
- **The server instructions get one line** about `create_task`; the test keeps them under Claude Code's 4 KB cap.
- **No change to the `/pm:work` text**, so the plugin needs no update.
- **README:** add the tool to the MCP tools table and say where Claude's drafts show up.

## Left to the builder

The label's look and wording in the UI, and the exact tool description.

## Rollout

Deploying keeps sign-ins (tokens live in the database on the VM's disk). New Claude Code sessions see `create_task`; running ones need `/mcp` → reconnect or a restart.
