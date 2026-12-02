# Ask Claude to check: design

## Why

The user tested task #8 and attached screenshots to every step: all steps passed. They wanted Claude to look at the screenshots and, if everything is right, mark the task done. The app offers only two actions:

- **Mark done:** Claude never sees the results.
- **Send results to Claude:** this reopens the task for re-planning. Claude submits a plan, the user accepts it, and Claude hands back nothing new. That's four steps for a yes.

The user asked for "Ask Claude to check" plus a checkbox that lets Claude mark the task done ("yes, add Ask Claude to check and deploy it, also add a checkmark to claude can mark as done").

## Goals

1. On a task waiting for review, the user can ask Claude to check their results (test steps, notes, screenshots, comments) **without changing the task's status**.
2. A checkbox, "Claude may mark it done if everything looks right", lets Claude finish the task. It is off by default.
3. Claude answers through a new tool: everything looks right, or what looks wrong. The answer shows on the task page.
4. Claude can't miss a check request. It ranks first in `wait_for_activity` and in the "other tasks" list of `report_progress`, and its next step says what to do.

## Non-goals

- Claude fixing anything from a check. A problem still goes through **Request changes**, then a plan, then acceptance.
- Claude marking done without the user's tick.
- A check on a task that isn't waiting for review.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **New message kinds `check` / `check_done` + a `finish_check` tool** | Reuses the preview, hash and send flow and the freezing of results and screenshots. The checkbox picks the kind, so the preview shows the exact permission Claude gets. Needs one new tool, so running sessions reconnect once. | **Chosen** |
| Send results with a comment "just check" | No code, but reopens the task: the four-step loop above | Rejected |
| A flag on the message (new column or API parameter) | Same behaviour, more plumbing (the preview and send API, a new table for the flag) | Rejected |

## Design

### Message kinds `check` and `check_done`

Labels:
- **`check`:** "Ask Claude to check".
- **`check_done`:** the same, with "Claude may mark it done" ticked.

**Built from:** the latest round's unsent step results and screenshots, plus unsent comments and their screenshots, the same as `review_changes`.

**Blockers:**
- Status isn't `needs_review`: "Claude can check your results once it has handed in its work."
- The previous check is unanswered: "Claude hasn't answered your last check yet."
- A step is marked Doesn't work: "A step doesn't work. Use Send results to Claude so it can plan a fix."
- There are steps but none is marked and there's no comment: "Mark the steps you tested first."
- There are no steps and no comment: "Add a comment or a screenshot for Claude to check."

**Body:**

> The user tested your work and asks you to check their results. They did not ask for changes. Look at each result, note and screenshot (the screenshots are attached in get_task). Do not change any code for this task. Then call finish_check: ok true if everything matches what the user should see, or ok false with what looks wrong.

This is followed by a line that depends on the checkbox:
- **ticked:** "The user allows you to mark the task done: finish_check with ok true marks it done."
- **unticked:** "The user marks the task done themselves."

Then the test results and the comments, in the `review_changes` layout.

**Sending:**
- freezes the comments, step results and screenshots, as every send does, so Claude can see the screenshots;
- leaves the status at `needs_review`;
- has no `revision_id`.

### Claude's answer: `finish_check(task_id, ok, note)`

**Stored in** a new table:

```sql
check_answers (message_id PK → messages CASCADE, task_id → tasks CASCADE,
               ok INTEGER, note TEXT, marked_done INTEGER, created_at)
```

There is no migration.

**A pending check** is the task's latest message, when it is a `check` or `check_done` with no answer.

**Refused when:**
- Claude can't see the task, or the task is closed;
- the status isn't `needs_review` (for example, the user already marked it done);
- there's no pending check: "There is no check request waiting on task N.";
- Claude hasn't read the check: "Call get_task first: it shows the user's results and screenshots."

The note must not be empty.

**Effect:**
- Records the answer.
- With `ok` and `check_done`, sets the status to `done` and records `marked_done`.
- Otherwise the task stays `needs_review` for the user.

**Replies to Claude:**
- **Marked done:** "Task #N is done: the user allowed you to mark it done. Next: wait_for_activity."
- **Ok:** "Told the user everything looks right. They mark task #N done."
- **Problem:** "Told the user what looks wrong. Don't change anything for task #N until they send changes."

### How Claude finds it

- **`actionable`:** a `needs_review` task with a pending check ranks 1.
- **`nextStepFor` for `needs_review` with a pending check:** "The user asks you to check their test results. Call get_task to see them and the screenshots, then call finish_check with ok and a note. Do not change any code." With `check_done` it adds: "The user allows you to mark it done: finish_check with ok true does that."
- **`INSTRUCTIONS`:**
  - Rule 6 ends: "Only the user marks tasks done, unless they ask you to check their results and allow it (finish_check)."
  - The order of work starts: "user feedback and check requests".
  - It must stay under 4 KB.
- **`renderClaudeView` history:** "### Your check of the user's results: looks right / found a problem (marked done)" with the note.
- **`workPrompt`:** unchanged. Items carry their next step.

### UI

**Reply panel, `needs_review`:**
- The buttons are **Mark done**, **Ask Claude to check**, and **Send results to Claude** (or **Request changes**).
- The preview of a check carries the checkbox "Claude may mark it done if everything looks right". Ticking it re-previews as `check_done`.
- **After sending:**
  - `check`: "Sent. Claude checks your results and tells you what it finds."
  - `check_done`: "Sent. If everything looks right, Claude marks it done."
- **While a check is pending,** Ask Claude to check is disabled with "Claude hasn't answered your last check yet." Mark done and Request changes stay available.

**Task page:**
- **A "Claude checked your results" block** lists each answer: ✓ Looks right or ✗ Found a problem, the time, the note (Markdown), and "It marked the task done." when it did.
- **`explain()` for `needs_review`:**
  - pending and unread: "You asked Claude to check your results. It hasn't read them yet."
  - pending and read: "Claude is checking your results."
  - latest answer ok: "Claude checked your results: everything looks right. Mark it done."
  - latest answer a problem: "Claude found a problem in your results. Read its answer, then request changes or mark it done."
- **`explain()` for `done`,** when Claude marked it: "Done. Claude checked your results and marked it done."
- **"Sent to Claude" labels:**
  - `check`: "You asked Claude to check";
  - `check_done`: "You asked Claude to check and mark it done".

**Status and list:**
- `TaskSummary.checking` is a pending check.
- The badge reads "Claude is checking" (Claude's color).
- The task moves to the "With Claude" group.

**REST:** `messageKind` accepts both kinds.

**Docs:**
- **README:** the review step and the MCP table.
- **`docs/design.md`:** the kinds, the tool and the guards.

## Left to the builder

The exact copy, within the tone above.
