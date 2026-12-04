# Task Priority and Related Tasks: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A High/Normal/Low priority that steers Claude's order, plus a Related tasks section built from `#N` mentions.

**Architecture:**
- **Priority:**
  - storage: a `task_priority` table;
  - domain: `setPriority`;
  - `actionable()` sorts by stage rank, then priority;
  - MCP: `create_task.priority`;
  - the UI sorts by it.
- **Related tasks:**
  - a pure module, `server/domain/refs.ts`, also used by the web link rule;
  - the domain's `relatedTasks` scans the project's texts;
  - `TaskDetail.related`.

**Tech Stack:** Node 24 (TypeScript), `node:sqlite`, the MCP SDK, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-04-priority-and-related-design.md`

## Global Constraints

- **Priority values:** `high`, `normal`, `low`. The default is `normal`.
- **Refusal copy:** "Priority must be high, normal or low."
- **No migration:** new `CREATE TABLE IF NOT EXISTS` only.
- **INSTRUCTIONS** stay under 4 KB.
- **Related directions:** `mentions` (this task mentions it), `mentioned_by`, `both`. Labels: "mentioned here", "mentions this", "both ways".

## Review Focus

1. **Stage still wins:** an accepted plan with Low priority comes before a queued draft with High priority. Tested in Task 1.
2. **No false mentions:** "PR #13", `#5` inside code, a task in another project, a missing id and the task itself are never related. Tested in Task 2.
3. **Priority on done or closed tasks** can still change, and has no effect on Claude. Tested in Task 1.
4. **An old client** that sends no priority on create gets `normal`. Tested in Task 1.
5. **Phone width (390 px):** the header priority switch and the Related section fit. Checked in the browser.

---

### Task 1: Priority (server)

**Files:**
- `server/db.ts`, `server/domain/types.ts`, `server/domain/tasks.ts`, `server/domain/render.ts`, `server/mcp.ts`, `server/api.ts`.
- Tests: `tests/domain.test.ts`, `tests/flow.test.ts`.

**Interfaces:**
- `PRIORITIES`, `type Priority`.
- `setPriority(taskId, raw): Priority`.
- `createTask({…, priority?})` and `claudeCreateTask({…, priority?})`.
- `TaskDetail.priority`, `TaskSummary.priority`, `ActionItem.priority`.

**Steps:**
- [ ] **Failing tests.**
  - `priority: normal by default, set and cleared, unknown refused`.
  - `claude takes higher priority first within a stage, but the stage still comes first`.
  - Flow: `create_task with a priority; list_tasks and get_task show it`.
- [ ] **Implement**, then run `npm test` and `npm run typecheck`. Commit.

### Task 2: Related tasks (server)

**Files:**
- Create `server/domain/refs.ts`.
- Modify `server/domain/tasks.ts`, `server/domain/types.ts`, `web/src/taskLinks.ts` (import the regexes).
- Tests: `tests/refs.test.ts`, `tests/domain.test.ts`.

**Interfaces:**
- `taskRefs(text: string): Set<number>`.
- `TaskDetail.related: RelatedTask[]`, where `RelatedTask = { id; title; kind; status; released; priority; direction }`.

**Steps:**
- [ ] **Failing tests.**
  - `taskRefs finds #N but not PR #N, code, or #/t/N`.
  - `related tasks come from mentions both ways, in the same project only`.
- [ ] **Implement**, then run `npm test` (including `tests/taskLinks.test.ts`, which must still pass). Commit.

### Task 3: Web and docs

**Files:**
- `web/src/api.ts`.
- `web/src/components/Status.tsx` (`PriorityTag`, `PriorityPicker`).
- `web/src/priority.ts` (`byPriority`) and `tests/priority.test.ts`.
- `TaskForm.tsx`, `TaskDetail.tsx` (the header switch, Related section), `TaskList.tsx`, `TaskBoard.tsx`, `styles.css`.
- `README.md`, `docs/design.md`.

**Steps:**
- [ ] **Failing test:** `byPriority sorts high, normal, low, then newest first`.
- [ ] **Implement.** Run `npm run typecheck` and `npm run build`.
- [ ] **Browser check** at 1280 px and 390 px:
  - set the priority on the form and on the task page;
  - the list and board order;
  - the Related section.
- [ ] Commit.
