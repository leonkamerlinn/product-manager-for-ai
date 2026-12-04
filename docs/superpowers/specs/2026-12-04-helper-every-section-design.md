# Ask the helper about every section: design

## Why

On a task page the user can ask the in-app helper (OpenRouter) only about the plan and Claude's questions. Claude's progress reports are dense and technical (the user's screenshot of "Progress from Claude": file paths, test counts, container names). The user wants to ask the helper about them, and "about all sections that exist".

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **A. Explain / Ask links in each section, the helper told which section** | Each answer is focused on what the user is reading. Reuses the helper panel and route. | **Chosen** (user: "da, napravi i deployaj") |
| B. One "Ask AI" box for the whole page | Simpler UI, but answers aren't focused, and the user asked for it per section | Rejected |

The helper already receives the whole task as Claude sees it: description, plans, messages, progress notes, the review summary, test steps and Claude's checks. So no new data reaches the model. The change is the way in, plus a prompt for each section.

## Design

**Sections and links.** Each section gets the same two links the plan has. "Explain" asks at once. "Ask" opens an empty box and waits for the user's question, with follow-ups.

| Section | Links | Shown when | The helper's "Explain" covers |
|---|---|---|---|
| Description | Explain the task / Ask about the task | always | what is being asked, and what is unclear or missing |
| Plan | Explain this plan / Ask about the plan | newest revision (unchanged) | unchanged |
| Progress from Claude | Explain the progress / Ask about the progress | there is progress | newest first: what Claude did, what changed for the user, what was tested, what is still open, what to check or decide next |
| Test it (and the test rounds) | Explain the steps / Ask about the steps | there are test steps | for each step of the latest round, how to do it in practice and what it checks, and what to report if it fails |
| Claude checked your results | Explain Claude's check / Ask about the check | Claude has answered a check | what Claude found, what it means, what the user can do next |

"Sent to Claude" (the user's own messages) and "What Claude sees" (raw text) get no links.

**Server.**
- `POST /api/tasks/:id/helper` takes an optional `section`: `description`, `plan`, `progress`, `tests` or `check`. An unknown value is refused with `invalid_input`.
- Without `section` and without `questionId`, the request is about the plan, as today.
- With `questionId`, the request is about the question, as today.
- **Refusals before the model is called:**
  - `plan` with no plan: "There is no plan yet." (unchanged)
  - `progress` with no progress: "Claude hasn't reported any progress yet."
  - `tests` with no steps: "There are no test steps yet."
  - `check` with no check answer: "Claude hasn't checked your results yet."
  - `suggest` without a question: "Suggest an answer needs a question." (unchanged)
- **The system prompt** describes the whole flow (plan, questions, implementation, progress, test steps, checks), not only the plan.

**Web.**
- A shared `SectionHelper` component (the links plus `HelperPanel`) replaces `PlanHelper`.
- `HelperPanel` takes the section, for the request and for its placeholder and hint.

**Unchanged:**
- nothing is sent to Claude;
- no new tables;
- no MCP changes;
- the model picker and the cost line.

## Non-goals

- Per-entry links (one per progress note).
- Helpers on "Sent to Claude" or "What Claude sees".
- Keeping conversations after the panel closes.

## Left to the builder

Exact copy within the existing `q-tools` style.
