# Claude marks a task done when it finishes: design

## Why

The user asked for "a checkmark which allows Claude to close task automatically after task is finished". Today every finished task waits in **Needs review** until the user presses **Mark done**, even when they trust the plan and don't want to look again. The only exception is the "Claude may mark it done" box from #17, and it works only after the user has tested and pressed **Ask Claude to check**.

## Approaches

| Option | When the user decides | Decision |
|---|---|---|
| **A. A checkbox in the Accept plan preview** | When they accept a plan, having read it | **Chosen** ("A, build it and deploy") |
| B. A checkbox on the new-task form | Before any plan exists | Rejected |
| C. One setting for the whole project | Once | Rejected: no per-task control |

## Design

**The setting.** It is per task, stored in a new table `task_auto_done (task_id PK → tasks ON DELETE CASCADE, set_at, used_at)`. A row means "Claude may mark it done when it finishes". `used_at` is set when Claude did. There's no migration.

**Accept plan preview.**
- A checkbox reads "Claude may mark it done when it finishes". It is ticked when the task already has the setting (a re-accept after a new revision) and unticked otherwise.
- Sending the accept saves the box's state: ticked adds the row, unticked removes it.
- The message text doesn't change. The setting can change later, so Claude reads it from the brief and `get_task`, not from the acceptance message.

**Task page.**
- While the task is `plan_accepted` or `in_progress`, the same checkbox shows under the status line, so the user can change their mind before Claude finishes.
- When Claude used it, the done status line reads "Done. Claude finished it and marked it done, as you allowed." The progress entry reads "marked done" instead of "ready for review".

**`submit_for_review` with the setting on.**
- With no `test_steps`, and no unsent comment from the user on the task, the task goes straight to `done`. The summary, branch and PR stay on the task.
- With `test_steps`, the task goes to `needs_review` as before, because the steps say only the user can check something.
- With an unsent comment, it also goes to `needs_review`: the user was writing something for Claude and should see the work first.
- Its result tells Claude which happened.

**What Claude reads.**
- **The brief** gets a line when the setting is on: submit_for_review without test_steps marks the task done, so only submit it once the work is finished and verified.
- **The `in_progress` next step and `get_task`** say the same.
- **INSTRUCTIONS rule 6** and the `submit_for_review` description mention it. INSTRUCTIONS stay under 4 KB.
- No new MCP tool, so the stale claude.ai connector doesn't matter. The behaviour is server-side.

**REST.**
- `POST /api/tasks/:id/send` takes an optional `auto_done` boolean. It is used only for `accept`.
- `PUT /api/tasks/:id/auto-done {on}` changes the setting while the task is `plan_accepted` or `in_progress`. Otherwise it is refused.

## Non-goals

- Reopening a task Claude marked done. A follow-up is a new task.
- A project-wide default.
- Setting it on the new-task form.

## Left to the builder

Exact copy and placement within the existing styles (reuse `.check-allow`).
