# Plan desk

A small local app for planning software work with Claude Code. You write issues and features (with screenshots). Claude Code connects over MCP, writes a plan with questions, and waits. You answer, comment and accept in the browser. Claude only implements after you accept.

## Run it

Needs Node 24+.

```sh
npm install
npm start            # builds the UI and serves http://127.0.0.1:4317
```

For UI work, `npm run dev` serves the same port with hot reload.

Data lives in `data/` (SQLite database and uploaded images). Delete that folder to start fresh. The server only listens on 127.0.0.1 and refuses other hosts and cross-site requests. There is no login.

## Connect Claude Code (once)

```sh
claude mcp add --transport http --scope user pm http://127.0.0.1:4317/mcp
```

Then open Claude Code in any repository and run:

```
/pm:work
```

Claude registers the repository as a project (named after the git root folder). Then it keeps going through the tasks for that project:

1. Addresses your feedback on its plans.
2. Starts plans you accepted.
3. Plans newly queued tasks while others wait for you.
4. Waits.

After about 25 idle minutes it stops. Run `/pm:work` again to resume.

## The loop

1. **Create** an issue (small fix) or a feature (bigger work) in a project. Add screenshots by pasting, dropping or picking files.
   - **Save as draft**: only you can see it.
   - **Save and send to Claude**: Claude can pick it up.
2. **Claude plans.** It claims the task, reads it and its screenshots, looks at the code without changing it, and submits a plan with the questions it can't decide itself.
3. **You review.** Answer the questions and add comments. If a question is unclear, use **Explain this question** or **Suggest an answer**. The helper sees the whole task and plan, but nothing it writes is sent anywhere. **Use as my answer** copies a suggestion into your answer box, where you can still edit it.
4. **Reply.** **Request changes** or **Accept plan** first shows the exact text Claude will receive. If anything changes before you press send, the app refuses and shows you the new text. Accept needs every question answered.
5. **Claude implements** only after `start_implementation` succeeds, which needs your acceptance. If the plan has to change midway, Claude submits a new revision and you accept again.
6. **Review.** When Claude submits its work, test it, then **Mark done** or **Request changes**.

Each task page has **What Claude sees**, showing the full text Claude gets for that task. **Sent to Claude** lists every message you sent, and when Claude read it.

## Statuses

| Status | Meaning |
|---|---|
| Draft / Queued | Yours until you send it. Queued means Claude can pick it up. |
| Claude is planning | Claude is writing or revising the plan. |
| Waiting for you | A plan revision needs your answers and decision. |
| Plan accepted | Claude may start implementing. |
| In progress | Claude is implementing the accepted plan. |
| Needs review | Claude says it's done. Test it. |
| Done | You marked it done. |

## MCP tools

| Tool | What it does |
|---|---|
| `register_project` | Creates the project for a repository, or finds it if it exists. |
| `list_tasks` | Lists tasks with the next allowed step for each. |
| `get_task` | Returns the full task: description, screenshots, every revision, your messages word for word, and progress. |
| `claim_task` | Takes a queued draft so Claude can plan it. |
| `submit_plan` | Submits a plan revision with questions. Refused while a plan is waiting for you. |
| `start_implementation` | The only way to start building. Returns the accepted plan and all your answers. |
| `report_progress` | Adds a progress note while Claude implements. |
| `submit_for_review` | Hands finished work to you for testing. |
| `wait_for_activity` | Returns the next work, or waits up to 110 seconds for some. |

## Helper

The helper runs your local `claude` CLI in headless safe mode, using your existing Claude Code login (no API key):
- no tools;
- no plugins, hooks, CLAUDE.md or MCP servers;
- no saved session.

Set `PM_HELPER_MODEL` to pick a model (for example `sonnet`). Set `PM_CLAUDE_BIN` if `claude` isn't on your PATH.

## Development

```sh
npm test             # domain rules + end-to-end flow over HTTP and MCP
npm run typecheck
```

Layout:
- `server/domain/tasks.ts`: every state change and its guards, shared by the UI API and MCP.
- `server/domain/render.ts`: builds every text Claude receives.
- `server/mcp.ts`: the MCP tools.
- `server/api.ts`: the REST API for the UI.
- `web/src/`: the React UI.
- `docs/design.md`: the rules in more detail.

Not in this version: video attachments, comments tied to specific plan lines, notes to Claude mid-implementation, editing a task after Claude claims it, and more than one user.
