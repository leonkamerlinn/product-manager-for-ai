# Tags, QA checklists, and four gaps (design, 2026-12-01)

> Approved by the user in plan mode on 2026-12-01. Their choices: fixed tag set; a QA task Claude files goes straight to "Needs you"; the same checklist on every review; all four extras (Close, Send all drafts, Screenshots in replies, Area filter).

## Context

Claude filed 22 tasks into `trading-algorithms`. Most are issues or features, but some are not:
- **Decisions for the user:** "Strategy: how S/R zones should be marked", "Replay: three choices".
- **Tests only the user can run:** "iPhone and Safari checks", "ClickShield: owner test of the sign-in parts".
- **Manual chores:** "This Mac: disk nearly full".

Every task gets the same "Issue/Feature" label and the same flow: send → plan → accept → build → review. The user can't tell at a glance what each one asks of them. A test like "iPhone and Safari checks" is queued, so Claude will write a *plan* for it.

The user wants:
1. **Tags**, to see what each task is.
2. **A QA flow:** Claude gives numbered steps (what to do, what you should see), the user marks each step and adds notes and screenshots from the iPhone, and the results go back to Claude.

The user's choices (AskUserQuestion):
- A **fixed tag set**.
- A Claude-filed QA task goes **straight to "Needs you"**.
- The **same checklist on every "Needs review"**.
- Add all four extras: **Close / Won't do**, **Send all drafts at once**, **Screenshots in replies**, **Area filter**.

## Ground rules (from the codebase)

- All rules live in `server/domain/tasks.ts`. REST (`server/api.ts`) and MCP (`server/mcp.ts`) call it. Every text Claude reads is built in `server/domain/render.ts`.
- **No migrations.** New data goes in new `CREATE TABLE IF NOT EXISTS` tables with `ON DELETE CASCADE` (the `task_git` / `tasks_by_claude` pattern).
  - `tasks.kind` has a CHECK constraint, so tags can't become new kinds.
  - `tasks.status` has no CHECK, so a new `closed` status needs no migration.
- The user's drafts stay invisible to Claude until a message sends them:
  - unsent answers, comments, results and images;
  - the preview → hash → send flow (412 if the text changed).
- `INSTRUCTIONS` must stay under 4 KB (a test enforces it; now 1713 chars).
- `workPrompt()` stays unchanged, so the `pm` plugin needs no update.

## Shipping in two PRs

**PR 1, sorting and cleanup:** tags, area filter, send all drafts, close. It ships fast, and the user can then have a session tag and clean up the 22 tasks.

**PR 2, QA:** test checklists, plus screenshots in replies (they share one image table).

Process for each PR:
1. Superpowers flow:
   - the design doc in `docs/superpowers/specs/2026-12-01-tags-and-qa-design.md`;
   - the plan in `docs/superpowers/plans/`;
   - executed inline with TDD.
2. A fresh opus review of the whole branch.
3. Open the PR, merge when CI is green, and notify the user (same as PR #9). Deploy runs on its own from `main`.

---

## PR 1: Tags, area filter, send all drafts, close

### Tags (fixed set, labels only, no effect on the flow)

- **The tag set.** `server/domain/types.ts` gets `TAGS = ['question','qa','bug','ops','manual'] as const` and `type Tag`. Labels and meanings for tooltips:

  | Tag | Meaning |
  |---|---|
  | Question | needs your decision |
  | QA | you test it |
  | Bug | something is broken |
  | Ops | servers, cloud, data, cleanup |
  | Manual | only you can do it |

- **Storage.** `server/db.ts` gets a new table:
  ```sql
  task_tags (task_id → tasks ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (task_id, tag))
  ```
- **Domain:**
  - `setTags(taskId, tags)` replaces the set. It works in any status. Unknown tags are refused (`invalid_input`) and duplicates are dropped.
  - `createTask` accepts `tags?`.
  - `TaskDetail.tags: Tag[]`.
  - `TaskSummary.tags` comes from `GROUP_CONCAT` and is parsed into an array in `listTasks`.
  - `ActionItem.tags`.
- **Claude:**
  - `create_task` gets `tags?: z.array(z.enum(TAGS))`.
  - A new tool, `tag_task(task_id, tags)`, works only on tasks visible to Claude (`visibleToClaude`). A session can then tag the 22 existing tasks.
  - `formatItems` shows tags: `- #12 [issue] [qa, ops] Title (status: …)`.
  - `renderClaudeView` adds a `Tags:` line under Project/Status.
- **REST:**
  - `PUT /api/tasks/:id/tags {tags}`.
  - `POST /api/tasks` passes `tags`.
- **UI:**
  - New `TagChip` (in `web/src/components/Status.tsx`), one color per tag in `styles.css` (light and dark).
  - A `TagPicker` of toggle chips is used in two places:
    - `TaskForm.tsx`, under the Issue/Feature switch;
    - the `TaskDetail.tsx` header, as an "Edit tags" toggle that works in any status.
  - `TaskList.tsx`: tag chips are the first item in `row-meta`. A second filter row reads "Any tag · Question · QA · Bug · Ops · Manual" (single select, combined with Issues/Features).

### Area filter (client only)

- **`TaskList.tsx`** derives the area from the title prefix.
  - The match is `/^([A-Za-z][\w .&/-]{0,23}):\s/`.
  - Prefixes like `Q7` are ignored.
  - A `<select>` reads "All areas" plus each area with its count. It appears only when there are at least 2 areas.
- **`create_task`** title hint becomes `'Start with the area, e.g. "Chart: crosshair sync"'`, so Claude keeps filling it in.

### Send all drafts at once

- **Domain:** `releaseMany(ids)` runs in one transaction. It releases each id that is still an unreleased draft, skips the rest, returns the count, and emits one change event.
- **REST:** `POST /api/tasks/release {ids}`.
- **UI:**
  - The "Drafts" group header gets a "Send all N to Claude" button. It respects the active filters.
  - It asks first: "Send N drafts to Claude? Claude plans them in order."

### Close / Won't do

- **Status:** `STATUSES` gets `'closed'`.
- **Storage:** a new table, `task_closed (task_id PK → tasks CASCADE, reason TEXT NOT NULL DEFAULT '', closed_at TEXT NOT NULL)`. There's no message row, so a closed task never shows "Claude hasn't read your reply".
- **Domain:**
  - `closeTask(id, reason?)` works from any status except `done` and `closed`.
  - A shared guard on every Claude action refuses a closed task: "The user closed task N (reason). Stop working on it and don't change anything for it."
  - `nextStepFor('closed')` says the same.
  - `actionable()` already ignores it.
  - `renderClaudeView` shows `Closed by the user: <reason>`.
- **REST:** `POST /api/tasks/:id/close {reason}`.
- **UI:**
  - A "Close…" button on the task page for every open status opens an inline form: optional "Why?" plus "Close task" / "Cancel". It doesn't use `window.prompt`.
  - Drafts keep their Delete button.
  - The "Closed" badge uses tone `done`.
  - The list gets a "Closed" group after "Done".
  - `explain()` covers closed tasks.

### PR 1 tests (`node:test`)

**`tests/domain.test.ts`:**
- Tags:
  - set and replace;
  - an unknown tag is refused;
  - `listTasks` and the detail show the tags;
  - Claude's `tag_task` works on released tasks and its own drafts, and is refused on the user's unsent drafts.
- `releaseMany` skips tasks that aren't drafts.
- Close:
  - works from each open status;
  - is refused on done and closed;
  - Claude's `claim_task`, `submit_plan`, `report_progress` and `submit_for_review` are refused with the closed message;
  - `claudeListTasks` shows the closed next step.

**`tests/flow.test.ts`:**
- `create_task` with tags over MCP, then the UI shows them.
- Closing a task while it's `in_progress`, then Claude's `report_progress` is refused.

**`tests/mcp*.test`:** INSTRUCTIONS are still under 4 KB.

---

## PR 2: QA checklists and screenshots in replies

### Data (`server/db.ts`)

```sql
test_steps   (id PK, task_id → tasks CASCADE, round INTEGER, idx INTEGER,
              action TEXT NOT NULL, expected TEXT NOT NULL, created_at, UNIQUE(task_id, round, idx))
test_results (step_id PK → test_steps CASCADE, outcome TEXT CHECK IN ('pass','fail','skip'),
              note TEXT NOT NULL DEFAULT '', updated_at, sent_message_id → messages)
reply_images (id PK, task_id → tasks CASCADE, comment_id → comments CASCADE NULL,
              step_id → test_steps CASCADE NULL, filename, stored_name, mime, size, created_at,
              sent_message_id → messages NULL,
              CHECK ((comment_id IS NULL) != (step_id IS NULL)))
```

- **`round`** is 1 for the first checklist and goes up by one on each later `submit_for_review`. Only the latest round can be edited.
- **`reply_images`** is separate from `attachments`, so task images, the helper, the brief and `attachment_count` don't change.
- **Shared image checks:** pull the checks out of `addAttachment` into a `storeImage(file)` helper (type, size, empty file, filename cleanup, write to `uploadsDir`) and use it in both places.

### Where checklists come from (Claude)

- **`create_task` + `test_steps?: {action, expected}[]`.** The task is filed as a test for the user:
  - one transaction: `createTask`, then `tasks_by_claude`, then round 1 steps;
  - the `qa` tag is added;
  - the status goes straight to `needs_review`, so it shows up in "Needs you".

  Claude has nothing to build, so this doesn't break the "Claude never works on its own ideas" rule.
- **`submit_for_review` + `test_steps?`:** adds the next round.
- **Tool descriptions:** "what to do (device, page, exact taps)" and "what the user should see".
- **INSTRUCTIONS** (the 4 KB test still applies):
  - Rule 6 becomes: finish with `submit_for_review`, including `test_steps` the user can tick through.
  - Rule 8 gains: tag tasks you file (question, qa, bug, ops, manual). To have the user check something themselves, call `create_task` with `test_steps`; it goes straight to them.

### The user's results (domain + REST)

- **`saveTestResult(stepId, {outcome|null, note})`** autosaves like an answer:
  - only while the task is `needs_review`, on a step in the latest round, before the result is sent;
  - `outcome: null` clears it.
  - REST: `PUT /api/test-steps/:id/result`.
- **`addReplyImage({stepId}|{commentId}, file)`:**
  - steps: only while the task is `needs_review`, latest round, unsent;
  - comments: only while the comment is an unsent draft;
  - `deleteReplyImage(id)`: unsent only;
  - `getReplyImage(id)`.
  - REST: `POST /api/test-steps/:id/images`, `POST /api/comments/:id/images`, `GET /api/reply-images/:id/file` (with `nosniff`, as attachments do), `DELETE /api/reply-images/:id`.
- **`deleteComment`** also deletes its image files from disk (the cascade removes only the rows).

### What goes back to Claude

- **The message.** "Send results to Claude" reuses `review_changes`. `build()` adds the latest round's results and the comments' image filenames.
- **Blocker:** "Everything passed. Mark it done, or add a comment if Claude should do something next." It applies when no step failed and there are no comments, so "all passed" never leaves a task stuck in planning.
- **What sending freezes:** the round's results and every image included get `sent_message_id`, the same way answers are frozen.
- **`renderMessage('review_changes', …)`** shows:
  - a count: N passed / failed / skipped / not tested;
  - for each failed, skipped or not-tested step: number, action, expected, note, screenshot filenames ("attached in get_task");
  - passed steps as a list of numbers;
  - comments with their screenshot filenames;
  - the existing "Next: plan these changes with submit_plan…" line.
- **`renderClaudeView`:**
  - the history gets "### Test steps you gave the user (round N)";
  - a "Screenshots the user sent" list shows sent reply images only.
- **`claudeView.images` order:**
  1. images from the newest message;
  2. task attachments;
  3. older reply images.

  The existing 8-image inline cap then keeps the freshest feedback. (Known limitation: in hosted mode, images past the cap are paths on the VM.)

### UI

- **New `web/src/components/TestChecklist.tsx`.** It shows in `TaskDetail` when the task has steps, after the plan and before progress.
  - Header: "Test it", round N, "3 of 6 checked".
  - One card per step:
    - the number;
    - the action (Markdown);
    - "You should see:" with the expected result (Markdown);
    - three large buttons: **Works / Doesn't work / Skip** (44px tap targets);
    - a note field, open by default on "Doesn't work";
    - "Add screenshot" (`<input type=file accept="image/*" multiple>`, which opens Photo Library or Camera on iPhone);
    - thumbnails with a remove button.
  - Saves notes after 500 ms of no typing, the same way answers already save.
  - Earlier rounds sit read-only in a collapsed "Earlier test rounds" section.
- **New `ImageStrip` component.** It handles upload and thumbnails, and both the checklist and `Comments.tsx` use it. Files picked for a new comment upload right after the comment is created.
- **`ReplyPanel.tsx`.** With steps, "Request changes" becomes **"Send results to Claude"**. "Mark done" asks first when failed results haven't been sent ("2 steps failed. Mark done anyway?").
- **"Sent to Claude"** shows thumbnails of the images each message carried.
- **Status label.** `needs_review` with steps reads **"Ready to test"** (`TaskSummary.test_step_count`).
- **`explain()`.** A standalone test says "Claude asks you to test this. Go through the steps, then mark it done or send the results."
- **Phone layout:**
  - it must work at 390px (iPhone);
  - the 600px and 900px breakpoints already stack the side panel below, so the flow reads steps, then Reply;
  - the sign-in page must work on the phone too.

### PR 2 tests

**`tests/domain.test.ts`:**
- `create_task` with steps → `needs_review`, `qa` tag, `by_claude`.
- Rounds go up with each `submit_for_review`.
- `saveTestResult` is refused:
  - on an older round;
  - outside `needs_review`;
  - after sending.
- The blocker fires when everything passed and there are no comments.
- Sending:
  - the message lists failures, notes and filenames;
  - the task moves to `planning`;
  - results and images are frozen.
- Reply images:
  - the type, size and empty checks;
  - the unsent-only delete;
  - Claude sees only images that were sent;
  - `deleteComment` deletes the files.

**`tests/render.test.ts` (or similar):** the `renderMessage` results layout, and test rounds in `renderClaudeView`.

**`tests/flow.test.ts`** (end to end):
1. MCP `create_task` with `test_steps`.
2. REST marks a fail with a note and a PNG.
3. Preview and send.
4. MCP `get_task` returns the results text and the image inline.

---

## Docs (both PRs)

- **`README.md`:**
  - tags and the area filter;
  - the QA flow (how a test reaches you, how to send results);
  - Close;
  - Send all;
  - MCP tools table: `tag_task`, `create_task` (`tags`, `test_steps`), `submit_for_review` (`test_steps`).
- **`docs/design.md`:**
  - state machine:
    - `(claude: create_task + test_steps) ──▶ needs_review`;
    - `any open status ──(you: close)──▶ closed`;
    - "send results" uses the same `needs_review ──▶ planning` edge;
  - guards for results, images, rounds and closed tasks.

## Verification

1. Run `npm test` and `npm run typecheck`. Build the web app (`npm run build`).
2. Run the app locally and drive it with Playwright, at desktop width and at 390×844 (iPhone):
   - **Tags:** add, edit and filter tags.
   - **Area filter:** filter by area.
   - **Send all:** send all drafts.
   - **Close:** close a task; check the badge and the group.
   - **QA:** file a QA task over MCP, then:
     - mark steps;
     - upload a screenshot;
     - check the "Mark done" confirm and the "Send results" preview.
   - **Comment screenshot:** attach a screenshot to a comment.
   - **Claude's view:** check "What Claude sees" for each.
   - Take screenshots before and after.
3. A fresh opus subagent reviews the whole branch. I fix Critical and Important findings with TDD.
4. Open the PR. When CI is green, merge (rebase), watch the deploy run, and send a push notification.
5. After deploy, the user runs `/mcp` → reconnect in running sessions. No sign-in is needed, and the plugin doesn't change.

## Not included (on purpose)

- Reopening a closed task. Closing asks for confirmation first.
- "Not before" dates (e.g. "ClickShield: day-3 check").
- Free-form tags.
- Pre-attached questions on Claude's Question tasks: they go through the normal plan flow.
- Fixing hosted image paths past the inline cap.
