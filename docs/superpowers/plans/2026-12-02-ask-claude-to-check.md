# Ask Claude to Check: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user can ask Claude to check their test results without reopening the task, and can let Claude mark it done.

**Architecture:**
- **Two message kinds, `check` and `check_done`,** go through the existing preview, hash and send flow. They freeze the results and keep the status.
- **A new table `check_answers`** holds Claude's answer, which comes through a new MCP tool, `finish_check`.
- **A pending check** is the latest message, when it is a check with no answer.

**Tech Stack:** Node 24 (TypeScript), `node:sqlite`, Express 5, MCP SDK, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-02-ask-claude-to-check-design.md`

## Global Constraints

- No migration: a new `CREATE TABLE IF NOT EXISTS check_answers`. `messages.kind` has no CHECK constraint.
- Sending a check never changes `tasks.status`. Only `finish_check` with `ok` on a `check_done` sets `done`.
- `INSTRUCTIONS` stays under 4 KB. `workPrompt()` stays unchanged.
- Drafts stay invisible to Claude until sent.

## Review Focus

1. **The user marks the task done, or sends Request changes, while a check is pending.**
   - `finish_check` is refused: the status isn't `needs_review`.
   - After Request changes, the latest message is no longer a check.
   - Tested in Task 1.
2. **`finish_check` before `get_task`.** Refused, so Claude looks at the screenshots first. Tested in Task 1.
3. **A second check while one is pending.** Blocked. After the answer, a new check needs new content: the results are frozen, so a comment. Tested in Task 1.
4. **The "Sent to Claude" label for a check that froze test steps.** It must read "You asked Claude to check", not "You sent test results". Checked in the browser.
5. **`ok: false` on `check_done`.** The task stays `needs_review` and `marked_done` is 0. Tested in Task 1.

---

### Task 1: Domain

**Files:**
- `server/db.ts`: the `check_answers` table.
- `server/domain/types.ts`:
  - `MessageKind` gains `'check' | 'check_done'`;
  - a `CheckAnswer` type;
  - `TaskDetail.checks: CheckAnswer[]`;
  - `TaskSummary.checking`.
- `server/domain/render.ts`:
  - `renderMessage` for the check kinds;
  - `NextStepInput.check: 'check' | 'check_done' | null`;
  - `nextStepFor('needs_review')`;
  - check answers in `renderClaudeView`.
- `server/domain/tasks.ts`:
  - `build` blockers and parts;
  - `sendMessage` keeps the status;
  - `pendingCheck`, `finishCheck`, `actionable`, `nextStep`, `getTaskDetail`, `listTasks`.
- Test: `tests/domain.test.ts`.

**Interfaces:** produces:
- `finishCheck(taskId: number, ok: boolean, note: string): { task: Task; markedDone: boolean }`;
- `CHECK_KINDS`.

- [ ] **Failing tests:**
  - `ask claude to check: results freeze, the status stays, claude finds it first and answers`. On an all-pass round with a screenshot:
    - the preview body has "asks you to check" and "The user marks the task done themselves";
    - after sending, the status is still `needs_review`, and the steps and images have `sent_message_id`;
    - `actionable()[0]` is the task, and its `next_step` matches `/finish_check/`;
    - `finishCheck` before `claudeGetTask` is refused with `/get_task/`;
    - after `claudeGetTask`, `finishCheck(id, true, 'All three screenshots match.')` keeps `needs_review` and `markedDone` is false;
    - `getTaskDetail().checks[0].ok` is 1;
    - a second `finishCheck` is refused with `/no check request/`.
  - `with the tick, claude marks it done; a problem leaves it with the user`:
    - `check_done`, then ok, gives `done` with `marked_done` 1;
    - a second task with `check_done`, then not ok, stays `needs_review`.
  - `check blockers`:
    - a failed step: "A step doesn't work…";
    - no marks and no comment: "Mark the steps you tested first.";
    - a pending check blocks a second one: "hasn't answered your last check";
    - not `needs_review`: refused.
  - `a check request ends when the user decides`:
    - after `markDone`, `finishCheck` is refused (status);
    - after a check plus `review_changes` with a comment, the task is `planning` and `finishCheck` is refused.
- [ ] Run `npm test`. Expected: the new tests fail.
- [ ] Implement.
- [ ] Run `npm test` and `npm run typecheck`. Expected: pass.
- [ ] Commit `feat(domain): ask Claude to check test results`.

### Task 2: MCP, REST, UI, docs

**Files:**
- `server/mcp.ts`: the `finish_check` tool and the `INSTRUCTIONS` rules 6 and order.
- `server/api.ts`: the message kinds.
- `web/src/components/ReplyPanel.tsx`.
- `web/src/pages/TaskDetail.tsx`.
- `web/src/components/Status.tsx`.
- `web/src/pages/TaskList.tsx`.
- `README.md` and `docs/design.md`.
- Test: `tests/flow.test.ts`.

- [ ] **Failing flow test** `the user asks claude to check and lets it mark done`:
  1. REST: result plus screenshot, then preview and send `check_done`.
  2. MCP: `wait_for_activity` lists the task with `finish_check`.
  3. MCP: `get_task` has the image inline.
  4. MCP: `finish_check` ok, and the reply says it is done.
  5. REST: the task is `done`, and `checks[0].marked_done` is 1.
- [ ] Implement, then run `npm test`, `npm run typecheck` and `npm run build`.
- [ ] Browser check at 1280 px and 390 px:
  - ask, then tick, preview and send;
  - the badge reads "Claude is checking";
  - Claude answers over MCP;
  - the answer block shows, and the status is done.
- [ ] Commit `feat: ask Claude to check (MCP, REST, UI, docs)`.
