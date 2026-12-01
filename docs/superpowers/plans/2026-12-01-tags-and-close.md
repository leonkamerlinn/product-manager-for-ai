# Tags, Area Filter, Send All, Close: Implementation Plan (PR 1 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tasks get labels (Question, QA, Bug, Ops, Manual) set by the user or Claude. The list can be filtered by tag and by title area. Every draft can be sent in one click. Any open task can be closed.

**Architecture:** Same as every rule so far. The domain owns everything (`server/domain/tasks.ts`); REST and MCP only translate. Each piece of new state gets its own table (`task_tags`, `task_closed`), so existing databases need no migration. `closed` is a new status (the `status` column has no CHECK constraint). The area filter runs only in the browser.

**Tech Stack:** Node 24 (TypeScript run directly), `node:sqlite`, Express 5, `@modelcontextprotocol/sdk`, zod 4, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-01-tags-and-qa-design.md` (the "PR 1" part)

## Global Constraints

- Tags: exactly `question`, `qa`, `bug`, `ops`, `manual`. Labels: Question, QA, Bug, Ops, Manual. Unknown tags are refused with `invalid_input`.
- Tags are labels only. They can be set in any status, and changing them never changes the flow.
- Claude may tag only tasks it can see (`visibleToClaude`): released tasks and its own drafts, never the user's unsent drafts.
- Close works from every status except `done` and `closed`. Claude's work actions on a closed task are refused with: `The user closed task N[ (reason)]. Stop working on it and don't change anything for it.`
- No migration: new tables use `CREATE TABLE IF NOT EXISTS` with `ON DELETE CASCADE`.
- `INSTRUCTIONS` stays under 4096 characters, and `workPrompt()` does not change.

## Review Focus

1. **Tagging the user's private draft through MCP** must be refused (the same visibility rule as `get_task`). Tested in Task 1.
2. **A closed task with an unread message** must not come back as work: `actionable()` ranks only planning, accepted, in-progress and queued tasks. Tested in Task 2.
3. **Releasing many tasks when some are no longer drafts** (claimed or deleted meanwhile): skip those and release the rest. Tested in Task 2.
4. **A tag string with a stray comma**, or a repeated tag: GROUP_CONCAT parsing must not create phantom tags. Validation makes that impossible; tested in Task 1.
5. **Area prefixes like "Q7:" or a long sentence with a colon** must not become areas. Covered by a unit test of `areaOf` in Task 4.

---

### Task 1: Domain: tags

**Files:** `server/domain/types.ts`, `server/db.ts`, `server/domain/tasks.ts`, `server/domain/render.ts`, `tests/domain.test.ts`

**Interfaces (produces):**
- `TAGS = ['question','qa','bug','ops','manual'] as const`, `type Tag`, `TAG_LABELS: Record<Tag, {label, meaning}>` (types.ts)
- `TaskDetail.tags: Tag[]`, `ActionItem.tags: Tag[]`, `TaskSummary.tags: Tag[]`
- `domain.setTags(taskId: number, tags: unknown): Tag[]`: replaces the set and returns it in TAGS order
- `domain.claudeSetTags(taskId, tags): Tag[]`: runs `visibleToClaude` first
- `createTask({..., tags?})` and `claudeCreateTask({..., tags?})`
- Claude's view shows a `Tags: qa, ops` line after Status (only when there are tags)

- [ ] Failing tests:
  - `tags are set, replaced, returned in a fixed order, and shown in the list and detail`
  - `unknown or malformed tags are refused and nothing changes`
  - `claude can tag what it can see, never the user's private drafts`
  - `claude files a task with tags`
- [ ] Implement, run `npm test`, commit `feat(domain): tags on tasks`

### Task 2: Domain: send many drafts, close a task

**Files:** `server/domain/types.ts`, `server/db.ts`, `server/domain/tasks.ts`, `server/domain/render.ts`, `tests/domain.test.ts`

**Interfaces (produces):**
- `STATUSES` gains `'closed'`
- `TaskDetail.closed: { reason: string; closed_at: string } | null`
- `domain.releaseMany(ids: unknown): number`
- `domain.closeTask(id: number, reason?: string): Task`
- `nextStepFor('closed')` returns `'Closed by the user. Do not work on it.'`
- `renderClaudeView` shows `Closed by the user: <reason>` (or `Closed by the user.` when there's no reason)

- [ ] Failing tests:
  - `releaseMany sends the unreleased drafts and skips everything else`
  - `any open task can be closed, with or without a reason; done and closed ones cannot`
  - `claude is told to stop when it acts on a closed task`
  - `a closed task is never work, and claude's list says so`
- [ ] Implement, run `npm test`, commit `feat(domain): send many drafts at once, close a task`

### Task 3: REST and MCP

**Files:** `server/api.ts`, `server/mcp.ts`, `tests/flow.test.ts`

- REST:
  - `PUT /api/tasks/:id/tags {tags}`
  - `POST /api/tasks/release {ids}` returns `{released: n}`
  - `POST /api/tasks/:id/close {reason}`
  - `POST /api/tasks` passes `tags`
- MCP:
  - `create_task` gains `tags`, and its title hint says "Start with the area".
  - New `tag_task(task_id, tags)`.
  - `formatItems` prints `[issue] [qa, ops]`.
  - INSTRUCTIONS rule 8 mentions tags.
- [ ] Failing tests:
  - `tags from Claude and the user show up on both sides`
  - `the user sends all drafts and closes a task; Claude is told to stop`
- [ ] Implement, run `npm test`, commit `feat(api,mcp): tags, send many drafts, close`

### Task 4: UI

**Files:**
- `web/src/api.ts`
- `web/src/components/Status.tsx`
- `web/src/components/Tags.tsx` (new: `TagChip`, `TagPicker`)
- `web/src/areas.ts` (new: `areaOf(title)`)
- `web/src/pages/TaskList.tsx`
- `web/src/pages/TaskDetail.tsx`
- `web/src/pages/TaskForm.tsx`
- `web/src/styles.css`
- `tests/areas.test.ts`

Changes:
- **Tags:**
  - Tag chips show in the list rows and in the task header.
  - The task header has an "Edit tags" toggle.
  - The form has a tag picker.
  - The list has a tag filter row.
- **Area:** an area `<select>` appears when there are at least 2 areas.
- **Send all:** a "Send all N to Claude" button on the Drafts group, with a confirm.
- **Close:**
  - The task page has a "Close…" inline form with a reason.
  - The list has a "Closed" group.
  - The status shows a "Closed" badge, and `explain()` covers it.
- [ ] Failing test: `areaOf takes a short leading label and ignores question numbers and sentences`
- [ ] Implement, run `npm run typecheck`, `npm test` and `npm run build`. Check in the browser at desktop width and at 390px. Commit `feat(ui): tags, area filter, send all drafts, close`

### Task 5: Docs

**Files:** `README.md`, `docs/design.md`

- [ ] Document tags, the area filter, "Send all" and Close. Add `tag_task` and the new `create_task` field to the MCP tools table. Update the state machine and guards. Commit `docs: tags, send all, close`
