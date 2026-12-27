# Antigravity builds: implementation plan

> **For agentic workers:** executed inline (superpowers:executing-plans), test first, one commit per task.

**Goal:** a task whose plan is accepted can be built by Antigravity (`agy`), checked by the runner, and reviewed by Claude.

**Architecture:** The server decides who builds a step and writes the whole prompt. The runner starts the work on the server, runs `agy` in the task's copy, commits, and hands in. From there everything is as in parts 1 and 2.

**Spec:** `docs/superpowers/specs/2026-12-27-review-step-design.md`, part 3.

## What was tried first (`agy` 1.6.4, throwaway folders)

| Question | Answer |
|---|---|
| Can a run be kept from the owner's tool servers? | **Yes**, for one run: `--settings '{"permissions":{"deny":["mcp(*)"]}}'`. Without it a tool that calls itself read-only runs unasked. The owner's settings file stays as it was |
| Can a build get out of the sandbox another way? | **It could.** `.agents/hooks.json` and `.agents/mcp_config.json` in the copy start programs outside of the sandbox: in the next run, and in the same run as soon as it starts a subagent |
| Can that be closed? | **Yes.** A deny rule `write_file(<copy>/.agents)`, with the whole path, holds for the file tools and for the shell (`Operation not permitted`), also for `.AGENTS`, a rename and a link. The same for `.agent`, `_agents`, `_agent`, `.gemini` and the copy's `.git` |
| Git in the sandbox | `git log` and `git diff` work with an allow rule `read_file(<repository>/.git)`. Writing there is refused |
| Pictures | Read from a file in the copy |
| The answer | `result.structured_output`. Signed out: exit 1, `authentication failed`. A session that is gone: exit 1, `conversation "…" not found` |
| Limits | `agy usage --json`: `remaining_fraction` and `reset_time` for each group of models |

## Global constraints

- Off until the owner turns it on. With it off, no text, step or page changes.
- `agy` runs with `--sandbox` and the deny rules, always. Its own settings are never changed, and no value of its files is printed.
- Tests use a stand-in for `agy`, never the network.
- Plain words, no em dashes, no names of the owner's projects.

## Decisions

- The setting is a section of its own, `antigravity: { on, command, model }`, and not one more entry in `drivers`: everything that goes through `drivers` (chats, the default account, the reviewer, who takes over at a limit) means Claude accounts.
- **Built by** has three choices: as the plan says, Claude (the account under **Run by**), Antigravity with a model.
- Antigravity takes the steps `start`, `build`, `fix`, and a message that comes while the task is being built. Every run gets the whole brief, also when it goes on in its session.
- Pages of the web are closed to it (`read_url`, `execute_url`, `download_url`). Its web search has no switch in 1.6.4: a rule `search_web(*)` is taken and does nothing.
- What the runner gives it lies in `.plandesk-task/` in the copy, which ignores itself for git and is taken away after the run.

## Review Focus

1. The owner writes while Antigravity builds: that run ends, nothing is handed in from it, and the next one has the message.
2. The owner presses **Let Claude build it** while a session of Antigravity's is on record: Claude does not try to go on in it.
3. Antigravity says it is done and changed nothing, or answers without the fixed fields.
4. A repository whose `.agents` is a link into another folder of the repository, or whose branch changes `.agents`.
5. The runner stops between the commit and the hand-in: the work is not lost and not built twice from nothing.

---

### Task 1: The server knows who builds

**Files:** `server/domain/types.ts`, `server/db.ts`, `server/domain/tasks.ts`, `server/api.ts`; test `tests/builders.test.ts`.

**Produces:** `RunnerInfo.antigravity: { model: string | null; models: string[] } | null` (from the hello); `BuilderChoice { builder: 'claude' | 'antigravity' | null; model: string | null }`, table `task_builder`; `domain.setBuilder(taskId, raw)`, `PUT /api/tasks/:id/builder`; `TaskDetail.builder: BuilderChoice`, `TaskDetail.builds: { by: 'claude' | 'antigravity'; model: string | null; because: 'owner' | 'plan' | 'default'; off: boolean }`; `RunnerItem.execution.agent_profile` may be `'antigravity'`.

- [ ] Tests: the owner's choice comes before the plan's, the plan's before the default; the plan's counts only when the runner has Antigravity on; "manual" beats all; `start`, `build`, `fix` and a message while building are Antigravity's, `claim`, `plan`, `check`, `review`, `finish` never; what a `finish` changed the plan of stays with the orchestrator; a model that is not a short name is refused; an older runner's items are as before.
- [ ] Code, green, commit.

### Task 2: The plan suggests who builds

**Files:** `server/mcp.ts`, `server/domain/render.ts`, `server/domain/tasks.ts`, `server/db.ts` (table `plan_builders`); test `tests/builders.test.ts`, `tests/mcp.test.ts`.

**Produces:** `submit_plan` takes `build_with` (`claude` | `antigravity`) and `build_with_why`; `RevisionDetail.build_with: { builder, why } | null`. The prompt of a planning step asks for it only when the project's runner has Antigravity on.

- [ ] Tests: kept with the plan; `antigravity` needs a reason; the prompt has the paragraph with it on, and is word for word as before with it off.
- [ ] Code, green, commit.

### Task 3: Starting, handing in and giving up, on the server

**Files:** `server/domain/tasks.ts`, `server/domain/handIns.ts`, `server/domain/render.ts`, `server/runnerApi.ts`, `runner/client.ts`; test `tests/builders.test.ts`.

**Produces:**
- `POST /runner/tasks/:id/build { runner_id, key, branch, worktree_path }` gives `{ key, prompt, pictures: { name, file }[] }`: it starts the task (or goes on), marks messages as read, and names the step as it is now. 409 when the task waits for another step.
- `GET /runner/tasks/:id/pictures/:name`.
- `POST /runner/tasks/:id/built { runner_id, key, session_id, result: 'done', summary, test_steps, branch, commit }`, or `{ …, result: 'stuck', reason }`: a hand-in, or `finish` by the orchestrator. `HandIn.stuck: string | null`.
- `renderBuilderPrompt(...)`, also what the task page shows.

- [ ] Tests: the prompt has the plan, answers, the acceptance, messages, what came back and the pictures' files; a second message ends the wait of the first; done makes a hand-in with builder `antigravity` and its session; stuck goes to `finish` with the reason in its prompt; a late answer is refused with 409; three refused hand-ins go to `finish`.
- [ ] Code, green, commit.

### Task 4: `agy` as a driver

**Files:** `runner/antigravity.ts`, `runner/drivers.ts` (what both drivers share: `launch`), `runner/config.ts`, `runner/settings.ts`; tests `tests/runner-antigravity.test.ts`, `tests/runner-config.test.ts`, `tests/runner-settings.test.ts`; stand-in `tests/support/fake-agy.ts`.

**Produces:** `AntigravityDriver` (`check()`, `start(run)`, `models()`, `limitedUntil(model)`), `antigravityArgs`, `closedTo(copy, repo)` (the rules), `BUILD_SCHEMA`; config `antigravity`.

- [ ] Tests: the exact arguments and rules, also for a linked `.agents`; events become the feed's; signed out, session gone, limit; `check` never repeats who is signed in; a driver named `antigravity` in `drivers` is refused; `set antigravity.on true`.
- [ ] Code, green, commit.

### Task 5: The runner builds with it

**Files:** `runner/build.ts`, `runner/loop.ts`, `runner/scheduler.ts`, `runner/worktree.ts` (the note of the setup goes with the copy); tests `tests/runner-build.test.ts`, `tests/runner-scheduler.test.ts`.

**Produces:** `runBuild(deps, run): Promise<RunOutcome>`: copy, setup command, start on the server, `.plandesk-task/`, `agy`, what it may not have touched, commit, answer.

- [ ] Tests, with the stand-in: a build to the pull request; sent back once, fixed in the same session; stuck, three failed runs, and a change to `.agents` go to Claude; nothing changed is a failed run; a message ends the run and is in the next prompt; at the limit it waits with the time, and **Let Claude build it** starts Claude in a session of its own; `setup_command` once, and again after the lock file changed; the runner's restart in the middle; the commit's text calls nobody.
- [ ] Code, green, commit.

### Task 6: What the owner sees

**Files:** `web/src/pages/TaskDetail.tsx`, `web/src/handIns.ts`, `web/src/components/HandIns.tsx`, `web/src/api.ts`, `apps/desktop/src/renderer/Settings.tsx`, `apps/desktop/src/shared/steps.ts`; tests `tests/handInsView.test.ts`, `apps/desktop/tests/app/review.test.ts`.

- [ ] **Built by** beside **Run by**, shown only where the runner has Antigravity on or the task says so; the plan's suggestion with its reason above **Accept**; "Built by Antigravity"; "could not finish it" with the reason; what it waits for, with **Let Claude build it**; Settings: **Antigravity** with a switch, a model and the command.
- [ ] Pictures, light and dark, wide and phone, looked at. Commit.

### Task 7: README, one real run, the whole check

- [ ] README. A real run on a throwaway repository: a build that passes, one that is sent back, one that is stuck. Whole suites, Linux, the real-app tests.
