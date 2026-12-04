# Ask the Helper About Every Section: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Explain and Ask links on the Description, Progress, Test steps and Claude's check sections, alongside the plan's.

**Architecture:**
- **Server:** the helper route takes `section`. `buildHelperPrompt` picks the section's label, its explain prompt and its refusal.
- **Web:** a shared `SectionHelper` (the links plus `HelperPanel`) is placed in each section.

**Tech Stack:** Node 24 (TypeScript), Express 5, the AI SDK with OpenRouter, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-04-helper-every-section-design.md`

## Global Constraints

- **Section values:** `description`, `plan`, `progress`, `tests`, `check`. With no section, the default is `plan`.
- **Refusals, verbatim:**
  - "Claude hasn't reported any progress yet."
  - "There are no test steps yet."
  - "Claude hasn't checked your results yet."
  - "section must be description, plan, progress, tests or check."
- **Link copy:**
  - Explain the task / Ask about the task
  - Explain the progress / Ask about the progress
  - Explain the steps / Ask about the steps
  - Explain Claude's check / Ask about the check
- Nothing is sent to Claude.

## Review Focus

1. **An old client** that sends no `section` behaves exactly as before: the plan, or the question. Covered by the existing tests.
2. **A section with no content yet:** refused before the model is called. Tested in Task 1.
3. **Description on a draft** with no plan works: there's no "no plan" refusal. Tested in Task 1.
4. **Phone width (390 px):** the links wrap without a horizontal scroll. Checked in the browser.
5. **Several panels open at once,** for example plan and progress: each keeps its own conversation. Checked in the browser.

---

### Task 1: Server

**Files:**
- `server/helper.ts`: `HelperSection`, `HelperRequest.section`, `buildHelperPrompt`, `HELPER_SYSTEM_PROMPT`.
- `server/api.ts`: validate `section`.
- Test: `tests/helper.test.ts`.

**Steps:**
- [ ] **Failing tests:**
  - `each section gets its own walkthrough`:
    - progress (`report_progress` note "Cache added") → the prompt matches `/Claude's progress reports/` and `/still open/`;
    - description on a released draft with no plan → 200 and `/the task description/`;
    - tests (`submit_for_review` with steps) → `/the test steps \(round 1\)/`;
    - check → `/Claude's check/`.
  - `asking about a section names it`: `{mode:'ask', section:'progress', message:'What is pm-app?'}` → `/The user asks about Claude's progress reports:\nWhat is pm-app\?/`.
  - `a section with nothing in it yet is refused before the model`: progress, tests and check on a planned task → 400 with the verbatim messages, and `lastCall` stays null.
  - `an unknown section is refused`: 400.
- [ ] **Implement,** then run `npm test` and `npm run typecheck`.
- [ ] Commit `feat(helper): explain and answer questions about any section of a task`.

### Task 2: Web and docs

**Files:**
- `web/src/api.ts`: `section?` in the helper body.
- `web/src/components/HelperPanel.tsx`:
  - a `section` prop, with a placeholder and hint for each section;
  - the exported `SectionHelper`.
- `web/src/pages/TaskDetail.tsx`: `PlanHelper` becomes `SectionHelper`, placed in Description, Check and Progress.
- `web/src/components/TestChecklist.tsx`: `SectionHelper` at the end of the section.
- `README.md`.

**Steps:**
- [ ] Run `npm run typecheck` and `npm run build`.
- [ ] Browser check at 1280 px and 390 px. Each section's links, Ask waits, Explain sends one request.
- [ ] Commit `feat: explain and ask links on every section of the task page`.
