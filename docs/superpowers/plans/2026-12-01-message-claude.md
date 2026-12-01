# Message Claude While It Works: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The user can send Claude a message on a task Claude is planning or building, and Claude can't miss it.

**Architecture:** Comments become writable in `planning`, `plan_accepted` and `in_progress`. A new message kind, `note`, sends them through the existing preview, hash and send flow without changing the status. Claude receives the message in the `report_progress` reply and in the `start_implementation` brief, and `submit_for_review` waits until it has been read.

**Tech Stack:** Node 24 (TypeScript), `node:sqlite`, Express 5, MCP SDK, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-01-message-claude-design.md`

## Global Constraints

- No new MCP tools.
- `INSTRUCTIONS` and `workPrompt()` stay unchanged.
- No migration: `messages.kind` has no CHECK constraint.
- The user's drafts stay invisible to Claude until they are sent.
- Sending a `note` never changes `tasks.status`.

## Review Focus

1. **`sendMessage`.** Today every kind other than `revise` and `accept` sets the status to `planning`. `note` must not. Tested in Task 1.
2. **A message sent while `plan_accepted`.** `start_implementation` marks every message read, so the brief must carry the message, or it is lost. Tested in Task 1.
3. **A preview opened in one status and sent after Claude moved the task on** (for example, it submitted for review). The send is refused with the blocker, and nothing is frozen. Tested in Task 1.
4. **Unsent message drafts when the task reaches `waiting_for_me` or `needs_review`.** They go out with the next reply, as comments always did. Covered by the existing behavior; no new code.
5. **`report_progress` on a task with no unread messages.** The reply is unchanged. Tested in Task 2.

---

### Task 1: Domain

**Files:**
- Modify:
  - `server/domain/types.ts`: `MessageKind` adds `'note'`;
  - `server/domain/render.ts`: `renderMessage`, `nextStepFor` and `renderBrief`;
  - `server/domain/tasks.ts`: `addComment`, `build`, `sendMessage`, `submitForReview`, `actionable`, `startImplementation`, and a new `claudeReadMessages`.
- Test: `tests/domain.test.ts`

**Interfaces:** produces `claudeReadMessages(taskId: number): Message[]`.

- [ ] **Failing tests:**
  - `a message while claude builds: sent from comments, the status stays, claude reads it before review`. Checks:
    - the status stays `in_progress`;
    - `kind` is `note`;
    - the comment is frozen;
    - `submitForReview` returns `invalid_state` matching `/not read/`;
    - the next step matches `/get_task/`;
    - the task ranks first in `actionable`;
    - `claudeReadMessages` returns the message once, then `[]`;
    - `submitForReview` then works.
  - `a message needs text and goes only while claude plans or builds`. Checks:
    - an empty note is blocked: "Write a message first.";
    - on a `waiting_for_me` task and a `needs_review` task, the blocker is "A message can be sent while Claude is planning or building this task.";
    - `sendMessage` returns `invalid_state` and freezes nothing;
    - `addComment` on an unreleased draft returns `invalid_state`.
  - `a message sent before claude starts is in its brief`: the brief contains the text between `BEGIN`/`END`, under "Messages from the user since acceptance".
  - `a message while claude plans: read it before the plan`. Checks:
    - `submitPlan` returns `invalid_state`;
    - the next step matches `/get_task/`;
    - after `claudeGetTask`, `submitPlan` works.
- [ ] Run `npm test`. Expected: the new tests fail.
- [ ] Implement.
- [ ] Run `npm test` and `npm run typecheck`. Expected: all pass.
- [ ] Commit `feat(domain): message Claude while it plans or builds`.

### Task 2: MCP, REST and UI

**Files:**
- Modify:
  - `server/mcp.ts`: `report_progress` appends the unread messages;
  - `server/api.ts`: `messageKind` accepts `note`;
  - `web/src/components/ReplyPanel.tsx`;
  - `web/src/pages/TaskDetail.tsx`.
- Test: `tests/flow.test.ts`

- [ ] **Failing test** `the user messages claude mid-build: report_progress carries it once`, over REST and MCP. Checks:
  - the first `report_progress` reply contains `BEGIN MESSAGE FROM USER` and the comment;
  - the second reply does not;
  - over REST the message has `delivered_at`;
  - `submit_for_review` succeeds.
- [ ] Run `npm test`. Expected: the new test fails.
- [ ] Implement MCP and REST, then the UI. ReplyPanel:
  - "Send to Claude" (`open('note')`) in the working statuses;
  - `KIND_LABEL.note` is "Message to Claude".

  TaskDetail:
  - Comments in the working statuses, labeled "Message Claude";
  - `MSG_LABEL.note` is "You sent a message";
  - `explain()` mentions an unread message.
- [ ] Run `npm test`, `npm run typecheck` and `npm run build`. Expected: clean.
- [ ] Check in the browser, at desktop and 390 px: on an in-progress task, write a message, preview it, send it; the status line, the history label and Claude's view all show it.
- [ ] Commit `feat: message Claude while it works (MCP, REST, UI)`.

### Task 3: Docs

- [ ] **`README.md`:** the reply section and the `report_progress` row.
- [ ] **`docs/design.md`:** the `note` kind and the guards.
- [ ] Commit `docs: messages while Claude works`.
