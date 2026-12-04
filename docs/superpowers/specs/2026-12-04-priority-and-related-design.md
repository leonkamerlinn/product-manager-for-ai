# Task priority and related tasks: design

## Why

The user asked to "add a task priority" and to "see if one task [has] related tasks".
- Claude files many tasks (22 in trading-algorithms), and the user wants to say which ones matter most.
- Tasks often depend on each other ("blocked by #24"), but nothing on a task shows its neighbours.

## Approaches

**Priority:**

| Option | Trade-off | Decision |
|---|---|---|
| **A. Priority steers Claude:** High/Normal/Low, Claude takes higher priority first within each stage, and the list and board sort by it | Small server and MCP changes | **Chosen** ("A, build it and deploy") |
| B. A label only for the user | Claude keeps working in number order | Rejected |

**Related tasks:** built automatically from the `#N` mentions already in the task's texts, in both directions. This was my proposal, and the user didn't ask for manual linking. Manual links would add typing for the user and a new tool for Claude. Claude already writes `#N`.

## Design

### Priority

**Levels and storage:**
- Levels are `high`, `normal` and `low`; the default is `normal`.
- They are stored in a new table, `task_priority (task_id PK → tasks ON DELETE CASCADE, priority CHECK IN ('high','low'), set_at)`. Normal means there is no row.

**Who sets it:**
- **The user:** on the new-task form, and on the task page in any status, as a High / Normal / Low switch.
- **Claude:** may suggest one when it files a task (`create_task`'s `priority`). It has no other way to change priority.

**Claude's order:**
- `wait_for_activity` ranks by stage as today, then by priority (high, normal, low), then by task number.
- So an accepted plan still comes before a queued draft, and among queued drafts the High ones are planned first.

**What Claude reads:**
- `list_tasks` and `wait_for_activity` show `priority: high` or `priority: low` on each item.
- `get_task` shows a `Priority:` line.
- INSTRUCTIONS say that higher priority comes first within each step.

**List and board:**
- Inside each group or column, tasks sort by priority, then newest first.
- High and Low show as a badge on rows, cards and the task header. Normal shows nothing.

**REST:**
- `PUT /api/tasks/:id/priority {priority}`.
- `POST /api/tasks` accepts `priority`.
- An unknown value is refused: "Priority must be high, normal or low."

### Related tasks

**What counts as a mention:**
- A `#N` mention in any of the task's texts: the description, plans and their `changes`, questions, answers, comments (sent or not), progress notes, Claude's check notes, and test steps.
- Mentions inside code spans or code blocks don't count, and neither do "PR #N" or "pull request #N", the same as the existing link rule.

**How a task becomes related:**
- **This task mentions another task:** "mentioned here".
- **Another task mentions this one:** "mentions this task".
- **Both:** "mentioned both ways".

**Which tasks show:**
- Only tasks in the same project, that exist, and that aren't the task itself.

**Code:**
- `TaskDetail.related` is computed when the detail is read.
- The regex moves to `server/domain/refs.ts`, and the web's link rule imports it, so the two rules can't drift apart.

**Task page:**
- A **Related tasks** section after the description, shown only when there are any.
- Each line has the `#N` title link, a priority badge (High or Low), the status badge, and the direction.

## Non-goals

- Manual links.
- Related tasks in the list or on the board.
- Related tasks in Claude's view.
- A priority filter.
- Claude changing priority after filing.

## Left to the builder

Badge colours, within the existing tokens.
