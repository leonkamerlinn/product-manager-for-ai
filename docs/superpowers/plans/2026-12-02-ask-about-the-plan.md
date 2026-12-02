# Ask the Helper About a Plan: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A plan without questions can still be explained and asked about through the in-app helper.

**Architecture:**
- The helper route already accepts a request with no `questionId` ("the plan").
- **Server:** gains a plan-specific `explain` prompt and two refusals.
- **Web:** gains two links under the newest plan revision that open `HelperPanel` without a question.

**Tech Stack:** Node 24 (TypeScript), Express 5, the AI SDK with OpenRouter, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-02-ask-about-the-plan-design.md`

## Global Constraints

- Nothing the helper writes is sent to Claude. There are no new tables and no MCP changes.
- Refusal copy, verbatim:
  - "There is no plan yet."
  - "Suggest an answer needs a question."
- The plan `explain` prompt covers what Claude will change and in what order, what the user will notice when it's done, and risks or open points worth asking Claude about before accepting. Plain words, under 250 words.
- The links read **Explain this plan** and **Ask about the plan**. They show only on the newest revision, in every status.

## Review Focus

1. **An older revision is selected in the tabs.** No links show, because the helper reads the newest revision. This is checked in the browser.
2. **Ask about the plan with no automatic request.** The panel must not call the server until the user types a question. This is checked in the browser through network requests.
3. **Suggest with no question, from a stale client or a hand-made request.** It is refused (400) and not sent to the model. This is tested in Task 1.
4. **A task with no plan yet** (a draft or claimed task). The request is refused before the model is called. This is tested in Task 1.
5. **Phone width (390 px).** The links and the panel fit without a horizontal scroll. This is checked in the browser.

---

### Task 1: Server prompt and refusals

**Files:**
- `server/helper.ts`: `buildHelperPrompt` and `HELPER_SYSTEM_PROMPT`.
- Test: `tests/helper.test.ts`.

**Interfaces:**
- Produces: `buildHelperPrompt(domain, taskId, { mode, questionId?, message?, history? })`. Its signature is unchanged.
- Consumes: nothing.

- [ ] **Failing tests in `tests/helper.test.ts`, under the route section.** Write a helper `taskWithPlan()`: `submit_plan` with plan `'Add a cache to the list'` and no questions.
  - **`explaining a plan without questions asks for a plan walkthrough`:** POST `{mode:'explain'}` returns 200. `lastCall.prompt` matches `/plan revision 1/` and `/what Claude will change/i`, and doesn't match `/what each option means/`.
  - **`asking about the plan sends the user's question`:** POST `{mode:'ask', message:'Why a cache?'}` returns 200, and `lastCall.prompt` matches `/Why a cache\?/`.
  - **`suggest needs a question`:** POST `{mode:'suggest'}` returns 400 with message "Suggest an answer needs a question.", and the runner is not called (`lastCall` unchanged).
  - **`no plan yet is refused`:** on a task released but not claimed, POST `{mode:'explain'}` returns 400 with message "There is no plan yet.", and the runner is not called.
- [ ] Run `node --test tests/helper.test.ts`. Expected: the four new tests fail.
- [ ] **Implement in `buildHelperPrompt`:**
  - With no `questionId`:
    - if there's no revision, `invalid_input` "There is no plan yet.";
    - if `mode === 'suggest'`, `invalid_input` "Suggest an answer needs a question.";
    - the label is `plan revision ${open.number}`.
  - `explain` without a question uses the plan prompt from Global Constraints.
- [ ] **`HELPER_SYSTEM_PROMPT`:**
  - "and may have asked the user questions";
  - add: "If the user's point would need the plan changed, tell them to write a comment and press Request changes; you cannot change the plan."
- [ ] Run `npm test` and `npm run typecheck`. Expected: pass.
- [ ] Commit `feat(helper): explain and answer questions about a whole plan`.

### Task 2: The plan links, the panel without a question, and the docs

**Files:**
- `web/src/components/HelperPanel.tsx`:
  - `questionId?: number`;
  - `start: 'explain' | 'suggest' | null`;
  - `onUse?`;
  - with no question, hide Suggest;
  - the placeholder;
  - with `start` null, autofocus and no first request.
- `web/src/pages/TaskDetail.tsx`: in the plan section, after `<Markdown>{rev.plan}</Markdown>`, when `rev.id === latest.id`:
  - a `.q-tools` row with the two links;
  - a `HelperPanel` keyed so each click restarts it.
- `README.md`: the review step (line 110).

- [ ] Run `npm run typecheck` and `npm run build`. Expected: pass.
- [ ] **Browser check, at 1280 px and 390 px:**
  - **Setup:** a local server with a stub key that fails, so the 503 or 502 message shows, or with the real flow up to the request. A plan without questions.
  - **Ask about the plan:** no request until the user types; the follow-up works.
  - **Explain this plan:** it sends one request.
  - **Older revision tab:** no links.
  - **Width:** no horizontal scroll.
- [ ] Run `npm test`. Expected: pass.
- [ ] Commit `feat: explain this plan and ask about the plan, from the plan itself`.
