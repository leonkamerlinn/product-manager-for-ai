# Message Claude while it works: design

## Why

The user accepted the plan for task #22 ("This Mac: disk nearly full"). Claude started building it and wrote to the user in a progress note. The user had no way to answer from the app.

Today a reply is possible only while something waits for the user: a plan (`waiting_for_me`) or finished work (`needs_review`). In `planning`, `plan_accepted` and `in_progress` the page says "Nothing to send right now." The server refuses comments in those statuses (`addComment`).

The user approved this design in the conversation ("yes, build it and put it on production").

## Goals

1. The user can send Claude a message on a task Claude is planning or building: `planning`, `plan_accepted` or `in_progress`.
2. Claude can't miss it:
   - **Mid-build:** `report_progress` returns the message itself.
   - **Starting:** the brief from `start_implementation` includes it.
   - **Planning:** `submit_plan` already refuses while a message is unread.
   - **Finishing:** `submit_for_review` refuses until the message is read.
   - **Choosing work:** in `wait_for_activity`, a building task with an unread message comes first. In `list_tasks` (sorted by id) its next step says to read it.
3. Sending a message doesn't change the task's status.

## Non-goals

- New MCP tools, or changes to `INSTRUCTIONS` or `workPrompt`. Running sessions need no reconnect, and the `pm` plugin needs no update.
- Messages on drafts, done tasks or closed tasks.
- A chat thread. A message is a one-way note, like the other replies.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **Reuse comments, plus a new message kind `note`** | The draft, preview, hash and send flow, the screenshots and the "Sent to Claude" history all exist already; drafts stay invisible to Claude until sent | **Chosen** |
| A separate "message" table and text box | Duplicates the comment drafts and screenshots | Rejected |
| Tell Claude to re-plan to ask questions | Needs no code, but stops the build for every small question | Rejected |

## Design

- **Comments.** `addComment` also works in `planning`, `plan_accepted` and `in_progress`.
- **New message kind `note`** ("Message to Claude"):
  - **Built from** the unsent comments and their screenshots.
  - **Blockers:**
    - outside those three statuses: "A message can be sent while Claude is planning or building this task."
    - no comment: "Write a message first."
  - **Body** (`renderMessage`):
    > Message from the user about this task. Take it into account before you continue. If it changes a plan the user already accepted, call submit_plan with a new revision and stop until the user accepts it.
    >
    > ## Message
    >
    > 1. …
  - **Sending** freezes the comments and screenshots like any send, has no `revision_id`, and leaves the status as it is.
- **Claude's side:**
  - **`claudeReadMessages(taskId)`** (new domain function) returns the unread messages and marks them read.
  - **`report_progress`** calls it. When there are messages, the reply reads:
    > Noted. The user sent you a message on this task. Read it before you continue:
    >
    > `<wrapped messages>`
    >
    > (then the other tasks that need you)
  - **`submitForReview`** refuses while a message is unread: "The user sent you a message on task N that you have not read. Call get_task first."
  - **`renderBrief`** adds "## Messages from the user since acceptance (verbatim)" for `note` messages sent after the acceptance message.
  - **`nextStepFor`**, when a message is unread:
    - `planning` with no revision yet: "The user sent a message. Call get_task to read it, then submit_plan with your plan and questions."
    - `plan_accepted`: unchanged (builder's call). The accept message is always unread in this status, so the flag can't tell a note apart. The brief carries the note anyway.
    - `in_progress`: "The user sent you a message on this task. Call get_task to read it before you continue. If it changes the accepted plan, call submit_plan with a new revision and stop until it is accepted."
  - **`actionable`:** an `in_progress` task with an unread message ranks 1, with feedback.
- **REST:** `messageKind` accepts `note`.
- **UI:**
  - **Comments** show in the three working statuses under the heading "Message Claude".
  - **ReplyPanel** shows "Send to Claude" there, with the same preview and send flow. After sending it shows "Sent. Claude reads it at its next step."
  - **"Sent to Claude"** labels the message "You sent a message".
  - **`explain()`** for `in_progress` (and `planning` before the first plan) adds "It hasn't read your message yet." while a message is unread.
- **Docs:** README (replies, MCP table) and `docs/design.md` (message kinds and guards).

## Left to the builder

Exact copy within the tone above.
