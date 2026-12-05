# UX pass: design

## Why

The user asked: "Can you improve UX and suggest any improvements". A read of the whole web UI found problems in four areas, and the user chose all four.

- **Phone task page.** Under 900 px the Reply panel (Accept plan, Mark done, Send results) is the last thing on the page. Inputs are 15 px, so an iPhone zooms the page on every focus. Edit, Delete and Remove are small text links side by side, and Delete on a draft comment is immediate.
- **Task page focus.** The line that says what the task needs is muted text under the tag and priority controls. During a review, Claude's summary sits below the whole accepted plan. `Close…` has a row of its own at the top of every open task. Text typed in the comment box is left out of the reply unless the user presses Add comment first.
- **Task list.** Done and Closed are always listed in full. There is no search and no task number on rows. Filters and scroll position reset on the way back from a task. Every tab is titled "Plan desk".
- **Status and safety net.** A queued task says "Claude picks it up next" even when no Claude session runs. The tab title count is the only sign that something needs the user. A failed background refresh replaces the task page with an error line and unmounts everything, so a half-typed comment is lost. The new-task form has no autosave.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **A. A targeted pass on the current structure** | Same React and hand-written CSS, no new dependencies. State that two places need moves into hooks, like `useAnswerDrafts`. | **Chosen.** The user approved the plan. |
| B. Adopt a UI library (Radix or shadcn with Tailwind) | Ready dialogs and toasts, but it rewrites the stylesheet and adds dependencies to an app that is small on purpose | Rejected |
| C. Rebuild the task page as one chat-style timeline | Fits the conversation with Claude, but it is a rewrite and puts the "exact text Claude gets" preview at risk | Rejected for now; listed under Later |

## Design

### Loading that keeps your place

- **A failed refresh keeps the page.** `useLoad` keeps its data when a reload fails and shows "Couldn't refresh this page. Trying again…" above the content. It retries after 3 s, 10 s, then every 30 s, and when the browser comes back online. Only a 404 drops the data. With nothing to show, the page shows the error and a **Retry** button.
- **Pages you have seen open at once.** `useLoad` takes an optional cache key. The last 30 results are kept in memory and shown while the fresh copy loads.
- **Scroll.** A new page opens at the top. Back and Forward return to where the page was scrolled.
- **Tab titles.** `(2) #12 Title · Plan desk` on a task, `(2) project · Plan desk` on a project, `Problems · Plan desk`. The count is the number of tasks that need the user, as today.
- **Connection.** The top bar shows "Reconnecting…" once the live-update stream has been down for 3 s.

### Task page

- **Callout.** The status sentence moves into a callout right under the title. It is amber when the task waits for the user, violet when it is with Claude, and plain otherwise. While a plan waits with unanswered questions it links to the first one: "Go to the first open question (2 left)".
- **Meta row.** Tags, priority and **Close task…** (a link) share one row under the callout. The close form is unchanged.
- **What Claude did.** In `needs_review` and `done`, the latest review summary gets its own block right after the description, and the Progress list leaves it out.
- **Plan.** The plan block is collapsible. It is open in `planning` and `waiting_for_me` and closed in every later status. Its summary reads "Plan · revision 2, accepted".
- **Draft buttons.** Send to Claude, Hold back and Delete show a busy state and their errors.

### Replying

- **Typed text is part of the reply.** Opening a preview, sending, and Mark done's check first add whatever is typed in the comment box as a draft comment, with its picked screenshots. The preview still shows the exact text and the hash check is unchanged. **Send to Claude** is enabled when there is a draft comment or typed text. Cmd/Ctrl+Enter in the box adds the comment.
- **Undo.** Deleting a draft comment hides it and shows "Comment deleted. Undo" for 6 seconds. The delete goes to the server after that, before any preview or send, and when the user leaves the page.
- **Recommendations.** Each "Claude recommends" line gets **Use this**, which copies it into the answer box. With two or more open questions that have a recommendation, a button above them reads "Answer the N open questions with Claude's recommendations". Both only fill answer boxes.

### Phone

- **Reply bar.** Under 900 px a bar is fixed to the bottom while the Reply panel is off screen and no field has focus:
  - plan waiting: **Accept plan**, **Request changes**, and the open-question count;
  - review: **Mark done** and **Send results** (or **Request changes** without test steps);
  - Claude planning or building: **Message Claude**, which focuses the message box.

  A button does what the panel's button does, then scrolls the panel into view. The bar is hidden while Claude is checking results.
- **No zoom.** Inputs, textareas and selects are 16 px under 900 px and on touch screens.
- **Tap targets.** Chips, segmented buttons, row actions and the thumbnail Remove are at least 44 px high on touch screens.

### Task list

- **Search.** A box, "Search title or #12". Every word must be in the title; `#12` or `12` matches that task number. `/` focuses it.
- **Task number** on every list row.
- **Filters stay.** Kind, tag, area and search are kept per project for the browser session.
- **Done and Closed.** Done shows the 5 most recently changed, then "Show all N". Closed is collapsed to its heading and count. The board's Done column shows 10, then "Show all N". While a search is active every match shows.
- **New task.** One primary button replaces New issue and New feature; the form's Issue / Feature switch decides. `c` opens it.

### Status and safety net

- **Is Claude working?** The server stamps Claude's last call per project, resolving the project from the task for calls that only carry a task id. `GET /api/projects` returns it as `claude_last_call_at`. The browser re-reads projects every 60 s while the tab is visible. One line shows it beside the With Claude group, above the board, and in the callout of a task that is with Claude:

  | Last call | Line |
  |---|---|
  | Up to 3 min ago | Claude is connected (last call 2 min ago). |
  | Up to 30 min ago, or nothing waits for Claude | Claude's last call: 12 min ago. |
  | Over 30 min ago and tasks wait for Claude | Claude's last call was 45 min ago and 3 tasks wait for it. If it stopped, run /pm:work in this repository. |
  | Never, and tasks wait for Claude | Claude hasn't called for this project yet. Run /pm:work in this repository. |
  | Never, nothing waits | no line |

- **Needs you.** The favicon gets an amber dot while any task needs the user. A **Notify me** switch in the top bar asks for permission and then sends a desktop notification when the count rises while the tab is hidden. It is hidden on touch devices and where notifications are unsupported.
- **Next task.** After Accept, Send and Mark done the Reply panel shows "Next: #14 Title", the next task in the project that needs the user (high priority first, then newest), or "Nothing else needs you in <project>."
- **New-task autosave.** Title, description, kind, tags and priority are saved per project in `localStorage` while typing, restored with "Restored what you were writing. Discard", and cleared on save. Images are not kept.

## Non-goals

- New dependencies, a design-system change, or new colours.
- Server changes beyond the per-project call stamp.
- Notifications when no tab is open.

## Later

A cross-project Needs you inbox, real push (PWA or Telegram), a diff between plan revisions, one-line quick capture, an in-page image viewer, reopening a done or closed task, and the chat-style timeline.

## Left to the builder

Spacing and the exact look of the callout, the reply bar and the search box, within the existing tokens (light and dark).
