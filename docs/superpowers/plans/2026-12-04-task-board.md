# Task Board: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Board view with stage columns, beside the list.

**Architecture:**
- A pure module, `web/src/board.ts`, maps a task to its column (tested with `node:test`).
- A `Board` component renders the columns.
- `TaskList` gets the switch.

**Tech Stack:** React 19, Vite, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-04-task-board-design.md`

## Global Constraints

- **Column order and titles:** Draft, Planning, Plan for you, In progress, Review, Done, then Closed (only with Show closed).
- The view choice uses the `localStorage` key `pm.view`, values `list` or `board`. The default is `list`, and every access is wrapped in try/catch.
- Only the board scrolls sideways. The page never does.

## Review Focus

1. **A released draft** goes in Planning (queued), not Draft. Tested in Task 1.
2. **`needs_review` while Claude is checking** goes in Review, and its badge says "Claude is checking". Tested in Task 1.
3. **Filters that leave a column empty:** the column still shows, with "Nothing here". Checked in the browser.
4. **Phone (390 px):** the board scrolls sideways and the page doesn't. Checked in the browser.
5. **Storage blocked:** the page still renders, as List. Checked by reading the code.

---

### Task 1: Column mapping

**Files:**
- Create `web/src/board.ts`, which exports:
  - `BOARD_COLUMNS: { key: ColumnKey; title: string; you?: boolean }[]`;
  - `boardColumn(t: Pick<TaskSummary, 'status' | 'released'>): ColumnKey`.
- Test: `tests/board.test.ts`.

**Steps:**
- [ ] **Failing test:**
  - `each status lands in its stage column`, one assertion per status, including a released draft → `planning`;
  - `the columns run in the order a task moves`: the keys are `['draft','planning','plan','building','review','done','closed']`.
- [ ] Run `node --test tests/board.test.ts`. Expected: it fails because the module is missing.
- [ ] Implement it, run the test, and commit.

### Task 2: The Board view and the switch

**Files:**
- Create `web/src/components/Board.tsx`.
- Modify:
  - `web/src/pages/TaskList.tsx` (the switch and Show closed);
  - `web/src/styles.css`;
  - `README.md`.

**Steps:**
- [ ] Run `npm run typecheck` and `npm run build`.
- [ ] Browser check, at 1280 px and 390 px:
  - columns and counts;
  - Send all;
  - Show closed;
  - the filters;
  - the choice remembered after a reload;
  - no page-level horizontal scroll.
- [ ] Commit.
