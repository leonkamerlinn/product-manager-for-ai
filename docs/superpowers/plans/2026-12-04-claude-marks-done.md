# Claude Marks a Task Done When It Finishes: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-task checkbox, ticked when the user accepts a plan, lets Claude's `submit_for_review` mark the task done.

**Architecture:**
- **Storage:** a new `task_auto_done` table.
- **Domain:** `submitForReview` reads the table; `sendMessage` (accept) and `setAutoDone` write it.
- **Claude's text:** the brief, the next step and `get_task` tell Claude about the setting.
- **Web:** the checkbox in the Accept preview and on the task page.

**Tech Stack:** Node 24 (TypeScript), Express 5, `node:sqlite`, the MCP SDK, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-04-claude-marks-done-design.md`

## Global Constraints

- No migration: a new `CREATE TABLE IF NOT EXISTS task_auto_done`.
- No new MCP tool. INSTRUCTIONS stay under 4 KB.
- The acceptance message text doesn't change with the checkbox.
- Checkbox copy: "Claude may mark it done when it finishes".
- The setting can change only in `plan_accepted` or `in_progress`. Refusal copy: "Claude may mark it done can be changed after you accept the plan and before Claude finishes."

## Review Focus

1. **Test steps.** `submit_for_review` with `test_steps` and the setting on goes to `needs_review`. Tested in Task 1.
2. **An unsent user comment** on an in-progress task, with the setting on, goes to `needs_review`. Tested in Task 1.
3. **Unticking before Claude finishes**, on the task page, means a normal review. Tested in Task 1.
4. **Re-accept after a new revision:**
   - the preview checkbox starts ticked when the setting is on;
   - accepting unticked turns it off.

   Tested in Task 1 at the domain level, and checked in the browser.
5. **Phone width (390 px):** the checkbox fits. Checked in the browser.

---

### Task 1: Server

**Files:**
- `server/db.ts`;
- `server/domain/types.ts` (`TaskDetail.auto_done`);
- `server/domain/tasks.ts`;
- `server/domain/render.ts`;
- `server/mcp.ts`;
- `server/api.ts`;
- test: `tests/domain.test.ts`.

**Interfaces (produces):**
- `TaskDetail.auto_done: { set_at: string; used_at: string | null } | null`
- `sendMessage(taskId, kind, hash, opts?: { autoDone?: boolean })`: `accept` only; `undefined` leaves the setting as it is.
- `setAutoDone(taskId: number, on: boolean): TaskDetail['auto_done']`
- `submitForReview(...)` returns `{ task: Task; markedDone: boolean }`.
- REST:
  - `POST /api/tasks/:id/send {kind, hash, auto_done?}`;
  - `PUT /api/tasks/:id/auto-done {on}`.

**Steps:**
- [ ] Write failing tests in `tests/domain.test.ts`:
  - `accepting with the tick lets claude mark it done when it finishes`:
    - `sendMessage(accept, hash, {autoDone:true})`, then `startImplementation`;
    - the brief matches `/marks it done/`;
    - `submitForReview` without steps gives `{markedDone: true}`, status `done` and `auto_done.used_at` set;
    - the progress `review_summary` `created_at` equals `used_at`.
  - `with test steps or an unsent comment it still goes to the user`: both give `needs_review` and `markedDone: false`.
  - `the user can untick it before claude finishes; only while accepted or in progress`:
    - `setAutoDone(false)` → needs_review;
    - `setAutoDone` on a draft or waiting task gives `invalid_state`.
  - `re-accepting without the tick turns it off; claude's view and next step say when it is on`:
    - `claudeGetTask` text matches `/marks it done/` while on;
    - `actionable` next_step for in_progress matches too;
    - after a re-accept with `{autoDone:false}` neither matches.
  - The existing accept tests stay the same (the message body is unchanged).
- [ ] Run `node --test tests/domain.test.ts`. Expected: the new tests fail.
- [ ] Implement, then run `npm test` and `npm run typecheck`. Expected: pass.
- [ ] Commit `feat: claude may mark a task done when it finishes, if the user ticked it`.

### Task 2: Web and docs

**Files:**
- `web/src/api.ts`: `send(taskId, kind, hash, autoDone?)` and `setAutoDone(taskId, on)`.
- `web/src/components/ReplyPanel.tsx`: the checkbox in the accept preview, with its state defaulting to `!!detail.auto_done`.
- `web/src/pages/TaskDetail.tsx`:
  - the checkbox under the status line in `plan_accepted` and `in_progress`;
  - the done status line;
  - the progress label "marked done".
- `README.md`: the review step and the MCP table row for `submit_for_review`.
- `docs/design.md`: the state machine line `in_progress ──(claude: submit_for_review, you allowed it, no test steps)──▶ done`.

**Steps:**
- [ ] Run `npm run typecheck` and `npm run build`. Expected: pass.
- [ ] Browser check at 1280 px and 390 px on a local server:
  - accept with the tick, then the task page shows the ticked box;
  - untick and re-tick, and it persists after reload;
  - an MCP `submit_for_review`, and the task shows Done with "marked done".
- [ ] Commit `feat: the claude-may-mark-it-done checkbox on accept and on the task page`.
