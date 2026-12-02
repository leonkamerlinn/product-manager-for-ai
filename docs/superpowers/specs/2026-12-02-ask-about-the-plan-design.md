# Ask the helper about a plan: design

## Why

On task #26 the plan has no questions, so the page shows no way to reach the helper. The user wanted to ask an AI about the plan before accepting it ("I want to have AI to ask some questions about the plan"). The only option was to write a comment and press Request changes. That sends the task back to planning, and Claude answers in a new revision.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| A. The Claude session that wrote the plan answers | Knows the code. Answers only while `/pm:work` runs, and needs a new MCP tool, which the stale claude.ai connector may not show. | Rejected by the user |
| **B. The in-app helper (OpenRouter) answers** | Instant, and works with no session running. Sees only the task as Claude sees it, not the code. Each question costs a little. | **Chosen** ("B, use existing openrouter") |

The helper already exists:
- `server/helper.ts` and `HelperPanel`;
- the `openrouter-api-key` secret is on the VM;
- the default model is Claude Haiku 5.5, with a picker.

The route already accepts a request with no `questionId`, and labels it "the plan". So the work is a way into the helper from the plan, plus better wording for a whole plan.

## Design

**Plan section of `TaskDetail`.** Under the plan text of the newest revision, show two links in every status:
- **Explain this plan** opens `HelperPanel` and asks at once (`explain`, no question).
- **Ask about the plan** opens `HelperPanel` empty, with the input focused, and waits for the user's question (`ask`).

**Where the links don't show.** When an older revision is selected in the tabs, there are no links, because the helper reads the newest revision.

**`HelperPanel` changes:**
- `questionId` is optional.
- `start` may be `null`: no automatic first request.
- Without a question:
  - hide **Suggest an answer**;
  - the input placeholder is "Ask about the plan" before the first answer and "Ask a follow-up" after it.

**`buildHelperPrompt` changes:**
- **`explain` without a question** uses a plan prompt: what Claude will change and in what order, what the user will notice when it's done, and risks or open points worth asking Claude about before accepting. Plain words, under 250 words.
- **Naming the plan:** the plan is named with its revision number ("plan revision N").
- **No plan yet:** a request with no question on a task with no plan is refused with `invalid_input` "There is no plan yet."
- **`suggest` without a question** is refused with `invalid_input` "Suggest an answer needs a question."

**`HELPER_SYSTEM_PROMPT` changes:**
- Claude "may have asked" questions.
- If the user's point would need the plan changed, the helper tells them to write a comment and press Request changes, because it can't change the plan itself.

**Unchanged:**
- nothing is sent to Claude;
- no new tables;
- no MCP changes.

**README:** the review step mentions **Explain this plan** and **Ask about the plan**.

## Non-goals

- Drafting a comment for the user ("Use as my comment").
- Asking the Claude session that wrote the plan.
- Keeping helper conversations after the panel closes.

## Left to the builder

The exact copy and the link placement, within the existing `q-tools` style.
