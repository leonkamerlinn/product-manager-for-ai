# Task board: design

## Why

The user asked for "columns where I will have sorted tasks by In progress, draft, ready for you, … It should have logical order." The project page is one list with five groups: Needs you, With Claude, Drafts, Done and Closed. "With Claude" mixes queued, planning and building tasks, so the user can't see at a glance which stage each task is in.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **A. A Board view beside the list, with a List / Board switch** | Each view does what it's good at: the list for long titles and phones, the board for where everything stands. Filters are shared. | **Chosen.** I proposed it and the user said "Go ahead, deploy it". |
| B. The board replaces the list | One view, but long titles and phones get worse | Rejected |
| C. One column for each exact status (8 columns) | Precise, but too wide, and "Plan accepted" and "Queued" are short stops | Rejected. Each card's status badge still shows the exact status. |

## Design

**Columns, in the order a task moves:**

| Column | Statuses |
|---|---|
| Draft | `draft`, not sent |
| Planning | `draft` sent (queued), `planning` |
| Plan for you | `waiting_for_me` |
| In progress | `plan_accepted`, `in_progress` |
| Review | `needs_review` (Needs review, Ready to test, Claude is checking) |
| Done | `done` |
| Closed | `closed`. Shown only with **Show closed**. |

**Column headers:**
- Each header shows the title and a count.
- The columns that need the user, **Plan for you** and **Review**, use the "you" colour.
- The **Draft** header has the **Send all N to Claude** button (the same action as the list).

**Cards:**
- **On the card:** the kind, `#id`, the title (the whole card opens the task), the tags, "by Claude", the PR link, the exact status badge, and "Claude hasn't read your reply".
- **Order:** newest first, the same as the list.

**View switch:**
- **List | Board** chips beside the filters.
- The choice is remembered in the browser (`localStorage`, with read and write errors ignored). The default is List.

**Filters:** Issues/Features, tag and area apply to both views.

**Layout:**
- **Wide screens:** the columns share the width, each at least 190 px. When they don't fit, only the board scrolls sideways, never the page.
- **Phone:** the same sideways scroll, with each column 80% of the screen width and snapping.

**Unchanged:** the server, the list view and every other page.

## Non-goals

- Drag and drop between columns. Statuses change only through the task flow.
- Ordering by priority.
- Saving the view on the server.

## Left to the builder

The exact card spacing and colours, within the existing tokens (light and dark).
