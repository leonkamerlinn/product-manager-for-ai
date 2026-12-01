# QA Checklists and Screenshots in Replies: Implementation Plan (PR 2 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude can hand the user step-by-step test steps, as a standalone QA task or with any finished task. The user marks each step Works / Doesn't work / Skip with a note and screenshots, then sends the results back. Comments on plans and reviews can carry screenshots too.

**Architecture:** The domain stays the single source of truth. New tables:
- `test_steps`, with a `sent_message_id` that freezes a whole round once the user sends it;
- `test_results`, a draft per step;
- `reply_images`, which belong to a step or a comment.

The user's results travel in the existing `review_changes` message, so the preview → hash → send guarantee covers them. Claude sees results and images only after they are sent.

**Tech Stack:** Node 24 (TypeScript run directly), `node:sqlite`, Express 5, `@modelcontextprotocol/sdk`, zod 4, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-01-tags-and-qa-design.md` (the "PR 2" part)

## Global Constraints

- A Claude-filed test (`create_task` with `test_steps`) skips the draft stage. It goes straight to `needs_review`, tagged `qa`, marked by Claude.
- A round is the list of steps given with one hand-off (`create_task`, or one `submit_for_review`). The **current round** is the latest one, while its steps are unsent and the task is `needs_review`. Only the current round is editable.
- Sending (`review_changes`) freezes the current round: every step, every result, and every image on those steps and on the sent comments.
- Blockers on sending:
  - When steps exist and nothing is marked failed or skipped and there are no comments: "Everything passed. Mark it done, or add a comment if Claude should do something next." That applies when every step passed; when nothing is marked yet, the text is "Mark the steps you tested, or add a comment describing what needs to change."
  - Without steps, the existing blocker stands: "Add a comment describing what needs to change."
- Claude never sees unsent results, notes or images.
- Images: PNG, JPEG, GIF or WebP, at most 10 MB, and at most 10 per step or comment. They are checked by the same code as task attachments.
- Steps: 1 to 30 per round. `action` and `expected` are required, at most 4000 characters each.
- `INSTRUCTIONS` stays under 4096 characters, and `workPrompt()` does not change.

## Review Focus

1. **Claude submits for review without steps after an earlier round was sent.** The old round must not come back as editable or as "Ready to test". Covered by the frozen-round rule; tested in Task 1.
2. **The user adds a screenshot after opening the preview.** The hash must change, so the send gets a 412 and the user sees the new text. Tested in Task 2.
3. **Two images share a filename** (`IMG_0001.png`). Claude must be able to tell them apart: they are referenced as `image <id>`. Tested in Task 2.
4. **Deleting a draft comment with images** removes the files from disk, not only the rows. Tested in Task 1.
5. **A Claude-filed test the user marks done without sending.** Nothing is sent, and the task is done. Tested in Task 1.

---

### Task 1: Domain: test rounds, results, reply images

**Files:** `server/db.ts`, `server/domain/types.ts`, `server/domain/tasks.ts`, `tests/domain.test.ts`

**Interfaces (produces):**
- Types:
  - `TestOutcome = 'pass'|'fail'|'skip'`
  - `TestStep {id, task_id, round, idx, action, expected, created_at, sent_message_id}`
  - `TestResult {step_id, outcome: TestOutcome|null, note, updated_at}`
  - `ReplyImage {id, task_id, comment_id, step_id, filename, stored_name, mime, size, created_at, sent_message_id}`
  - `TestStepInput {action, expected}`
- `TaskDetail.tests: (TestStep & {result: TestResult|null})[]` (every round, in order) and `TaskDetail.reply_images: ReplyImage[]`
- `TaskSummary.test_step_count`: the number of steps in the current round
- Domain functions:
  - `claudeCreateTask({..., testSteps?})`
  - `submitForReview(taskId, summary, git?, testSteps?)`
  - `saveTestResult(stepId, {outcome, note}): TestResult|null`
  - `addReplyImage({stepId}|{commentId}, file): ReplyImage`
  - `deleteReplyImage(id)`
  - `getReplyImage(id): ReplyImage & {path}`
- `storeImage(file)`: a shared check-and-write helper that `addAttachment` uses too

- [ ] Failing tests:
  - `claude files a test: it goes straight to the user, tagged qa`
  - `each submit_for_review adds a round; only the current round can be edited`
  - `results save as drafts and clear; bad outcomes and long notes are refused`
  - `screenshots attach to a step or a draft comment, with the attachment rules`
  - `deleting a draft comment deletes its screenshots from disk`
  - `a test the user marks done without sending stays private`
- [ ] Implement, run `npm test`, commit `feat(domain): test checklists and reply screenshots`

### Task 2: Sending results, and what Claude sees

**Files:** `server/domain/tasks.ts` (`build`, `sendMessage`, `claudeView`), `server/domain/render.ts`, `tests/domain.test.ts`

- `MessageParts.comments` becomes `{text, images: string[]}[]`. Image refs read `name.png (image 12)`.
- `renderMessage('review_changes')` with `tests`:
  - first line: "Test results from the user: changes requested.";
  - the existing Next line;
  - `## Test results (round N): a passed, b failed, c skipped, d not tested`;
  - the steps that didn't pass, in full (`N. FAILED: action` / `Expected:` / `Note:` / `Screenshots:`);
  - `Passed: 1, 3`;
  - comments, with their screenshots.
- `renderClaudeView`:
  - "### Test steps you gave the user (round N)" items in the history;
  - a "## Screenshots the user sent" list of sent reply images (id, filename, what each belongs to, path).
- `claudeView().images`, in order:
  1. sent reply images of the newest message;
  2. task attachments;
  3. older sent reply images.
- [ ] Failing tests:
  - `sending results freezes the round and tells claude what failed`
  - `the blockers: everything passed, nothing marked`
  - `a screenshot added after the preview changes the hash`
  - `claude sees only sent screenshots, newest first, told apart by id`
  - `comment screenshots go out with plan feedback too`
- [ ] Implement, run `npm test`, commit `feat(domain): send test results and screenshots to Claude`

### Task 3: REST and MCP

**Files:** `server/api.ts`, `server/mcp.ts`, `tests/flow.test.ts`

- REST:
  - `PUT /api/test-steps/:id/result`
  - `POST /api/test-steps/:id/images`
  - `POST /api/comments/:id/images`
  - `GET /api/reply-images/:id/file` (`nosniff`)
  - `DELETE /api/reply-images/:id`
  - raw image parsing shared with attachments
- MCP:
  - `create_task.test_steps` and `submit_for_review.test_steps`, with descriptions;
  - the create_task reply for a test says it went straight to the user;
  - INSTRUCTIONS rules 6 and 8.
- [ ] Failing test: `Claude asks the user to test; failed steps come back with notes and the screenshot inline`. It runs over MCP and REST and checks that `get_task` carries the image.
- [ ] Implement, run `npm test`, commit `feat(api,mcp): test steps, results and reply screenshots`

### Task 4: UI

**Files:**
- `web/src/api.ts`
- `web/src/components/ImageStrip.tsx` (new)
- `web/src/components/TestChecklist.tsx` (new)
- `web/src/components/Comments.tsx`
- `web/src/components/ReplyPanel.tsx`
- `web/src/components/Status.tsx`
- `web/src/pages/TaskDetail.tsx`
- `web/src/pages/TaskList.tsx`
- `web/src/styles.css`

Changes:
- **The checklist:**
  - shows the current round: Works / Doesn't work / Skip (44px), a note (opens on Doesn't work), screenshots, and "3 of 6 checked";
  - autosaves (note after 500 ms, outcome at once) and flushes before a preview;
  - earlier rounds are collapsed and read-only.
- **Comments:** screenshots on draft comments; files picked for a new comment upload after it is created.
- **ReplyPanel:**
  - "Send results to Claude" when there's a current round;
  - "Mark done" asks first when failed results are unsent.
- **Sent to Claude:** shows the thumbnails each message carried.
- **Status:** the "Ready to test" badge.
- **`explain()`:** a line for standalone tests and for reviews with steps.
- [ ] Run `npm run typecheck`, `npm test` and `npm run build`. Check in the browser at desktop width and at 390px: mark steps, upload, preview, send, mark done. Commit `feat(ui): test checklists and screenshots in replies`

### Task 5: Docs

- [ ] README: the QA flow, screenshots in replies, the "Ready to test" status, and the MCP table (`create_task` / `submit_for_review` `test_steps`). `docs/design.md`: the state machine edge for a test, plus the round and freeze guards. Commit `docs: QA checklists`
