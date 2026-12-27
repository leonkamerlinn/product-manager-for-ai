# The Senior Orchestrator reviews every build, and Antigravity builds (design)

Status: approved by the owner on 27 Dec 2026. Checked against the code by a fresh reader the same day, and corrected. Phase 2, Release 2 of `docs/promt.md`. Three parts, built, released and tried out in this order:

1. **The runner hands work in**: the checks, the push and the pull request move out of the agents.
2. **The review**: a step of its own in Plan desk, done by the Senior Orchestrator.
3. **Antigravity builds**: the first builder that is not Claude.

Codex and Cursor come after part 3 as further builders of the same kind. They are not in this design: Codex is not installed on the Mac, and Cursor's agent is signed out.

## Why

- Today a finished build goes straight to the owner. What the owner sees first is the builder's own summary, and nobody has compared it with the code.
- The owner wants routine building done by other tools, so that the main Claude limits last longer, without the quality going down.
- Both need the same thing: somebody senior who reads the actual change before the owner is told.

## Decided by the owner

- The review is its own step in Plan desk, seen on the task page (27 Dec 2026).
- After the orchestrator has sent a build back twice, it finishes the work itself. The owner sees it marked as not independently checked (26 Dec 2026).
- Builders never merge and never push to main. Merging into main is the owner's (`docs/promt.md`, rule 3).

## Goals

- The owner is told about a build only after the change itself was read and held against the accepted plan.
- The owner can follow it on the phone: who built, who reviewed, what was sent back and why.
- A builder cannot pass its own work, whatever it says.
- A build by Antigravity takes nothing from the Claude limits except the plan and the review.

## Non-goals

- Splitting a task, an integration branch, merging by the orchestrator (Release 3).
- Bake-off, roundtable (Release 4), cloud workers (Release 5).
- Reviewing chats, or tasks the owner runs by hand in a terminal.
- Plans written by anybody but Claude.

## Anti-goals

- The review must not become a second opinion on taste that sends good work round in circles.
- A task must never stand still without the page saying what it waits for.
- Nothing may look checked that was not.

## Approaches

| Question | Options | Decision |
|---|---|---|
| Where does the review happen? | **Its own step in Plan desk.** Visible anywhere, survives a restart, another account can take over, Releases 3 and 4 reuse it. Changes server, page and runner | **Chosen by the owner** |
| | Inside the runner at hand-in. Less work. Invisible while it runs, lost at a restart, rebuilt for Release 3 | Rejected |
| | The builder starts its own reviewer. Nothing forces it to | Rejected |
| How does a verdict reach Plan desk? | **As the fixed fields of the reviewer's answer, passed on by the runner.** No tool for it exists that a builder could call | My call |
| | As a new tool of Plan desk. A builder has the same sign-in, and would have to be kept from it | Rejected |
| What is a task under review called? | **It stays "In progress"**, and the page and the lists say which part: building, in review, being fixed, being finished | My call |
| | A new status. Every list, filter, board and older client would have to learn it | Rejected |

## What was tried first (27 Dec 2026, scratch repositories)

| Question | Answer |
|---|---|
| Can a reviewer be kept from editing and still answer in fixed fields? | **Yes.** `claude -p` with `--json-schema` and without the edit tools. On a build with three planted faults and a summary that praised it, it found all three and a missing test in 14 seconds, and changed no file |
| Does Antigravity (`agy` 1.6.4) build without anybody there? | **Yes.** `-p` with `--output-format stream-json --mode auto --no-server` edited, ran the tests and committed. 20 to 60 seconds for a small change, all tries together about 1% of the weekly limit |
| Does it answer in fixed fields, and go on in an earlier session? | **Yes, both** (`--json-schema`, `--resume <id>`; the first event has the id, the runner cannot choose it) |
| Does its own word count? | **No.** A run whose commit failed ended with `SUCCESS`, exit code 0 and an empty answer |
| What can it reach? | Its shell runs in a sandbox: no network, and the owner's home folder is closed apart from the copy it works in (the Mac's folder for temporary files is open). So its commands cannot push, use `gh` or install packages. Pages of the web and the owner's tool servers can be closed to it. Its web search cannot (1.6.4 has no setting or rule for it): what it searches for goes to Google, as what it reads does. In a worktree it can edit and run the tests, but not commit: the repository's `.git` is outside. `--add-dir` would open that |
| Does a stop work? | **Yes**, in a quarter of a second |
| Can its limits be read? | **Yes**, `agy usage --json`: what is left of the five hours and of the week, for its Gemini models and for the others, each with the time it starts again |

## What the owner sees

On the task page, under the plan, for each hand-in:

```
Built by       Antigravity       tests passed                      14:02
Review 1       Claude (opus)     sent back: 2 problems   [show]    14:05
Fixed by       Antigravity       tests passed                      14:11
Review 2       Claude (opus)     passed                            14:13
Ready for you to test                          [Open pull request]
```

- **show** opens the problems: file, line, what is wrong, what to do.
- A review that passed can have a note for the owner. It stands above the test steps.
- While a review runs or waits: "In review", by whom, since when, or what it waits for ("Both Claude accounts are at their limit until 16:30"). Beside it **Show it to me now**: the review ends and the task comes to the owner, marked **Not reviewed**.
- After two send-backs: "Claude finishes it", and in the end **Not independently checked: Claude finished this itself**, with the problems that were left at the second review.
- Lists, board and the app's left side show the part in a word: Building, In review, Being fixed, Being finished.
- **tests passed** stands there only when the runner ran them. A project without a test command says "no tests to run".
- A notification comes when the work is the owner's to test, as today. Not for a send-back. One comes when a finished build has waited an hour for a review that cannot start, with the reason.
- The app's **Agent's work** shows the reviewer's run like any other.

Per task, beside **Run by**, **Model** and **Effort**: **Built by** (the runner's default, a Claude account, or Antigravity with its models), and **Review** (on, off, or another reviewer).

In the Mac app's Settings: **Senior Orchestrator** with account, model and effort, and **Review finished work before I see it**. On from the start, with the default account, `opus`, `high`. They are kept in the runner's settings on the Mac, the one home of defaults, and the runner tells the server. The choices per task are on the task page, in the web app too.

Who builds, when more than one place says so: what the owner chose under **Built by**, then what the plan suggests, then **Run by**, then the default.

## Part 1: the runner hands work in

- The checks of `runner/gate.ts` (right branch, all committed, has the newest default branch, tests pass) become one function, used in both ways of handing in:
  - **Claude**: the hook on `submit_for_review`, as today, so it can still put things right in the same session. The call needs no `pr_url` any more. It leaves the hand-in on the server as *waiting for the runner*; the runner adds the commit and the result of the checks from the hook's marker. Without a marker (the CLI ignored the settings file) the runner does the checks itself. Nothing is reviewed, or shown as tested, before that.
  - **Any other builder**: the runner itself, when the agent's process has ended. What a check says goes back to the same session as the next prompt, three times at most.
- The runner itself pushes, not the hook: the commit that was checked, by its name, to the task's branch only. `--force-with-lease` after a rebase, never the default branch.
- **`deliver:<hand-in>` is a step of its own without an agent**, for projects with pull requests: push, then open the pull request or update the one there is. It comes when the work goes to the owner: after a review that passed, after the orchestrator finished, or at once without a review. The task changes its status only when the address of the pull request is saved, so a restart loses nothing and tasks that wait for this one do not start too early. After three failures the owner gets the task with the reason, and the tasks that wait go on waiting.
- The text of the pull request is the summary, the test steps and the mark (reviewed, not reviewed, not independently checked). Not what the review said, and no link to Plan desk: a repository can be public.
- The guard refuses an agent every push to the project's repository, and everything that writes to GitHub: `gh pr create`, `gh pr merge`, `gh api` with a method that writes. Reading stays, and so do pushes to scratch repositories on this Mac, which a project's own tests may do. This stops the plain ways, as today. It is no wall.
- The instructions an agent gets say so: commit, and hand in. The text on the task page is what is sent, as today. It depends on what the runner said it can do: an older runner still gets the old text, or every hand-in would be refused.
- Chats stay as they are.

## Part 2: the review

**Steps.** Beside the steps of today (`runner/scheduler.ts`, `stepOf` in `server/domain/tasks.ts`) there are three more with an agent, each named after the hand-in it is about:

| Step | Who | Ends with |
|---|---|---|
| `review:<hand-in>` | the orchestrator, always in a new session | passed, or sent back with problems |
| `fix:<hand-in>` | the builder, in the session it built in | a new hand-in |
| `finish:<hand-in>` | the orchestrator, in a new session that may edit | a hand-in that is not reviewed again |

- A task has one session on record today, and every step goes on in it. From now on the hand-in keeps the builder and its session, and `review` and `finish` never touch those.
- Passed: the task is **Ready to test**, or done when the owner allowed that (auto-done), as today without a review.
- Sent back the first time: `fix`. The second time: `finish`.
- When the owner asks for changes after testing, or accepts a changed plan, a new count begins. A plan that was changed in `finish` stays with the orchestrator.
- After `finish`, or after **Show it to me now**, auto-done does not count: the owner looks at it.

**What the reviewer gets:** the accepted plan with the owner's answers and messages, the commit it is about, the command that shows the change against the default branch, the problems of the review before, and the builder's summary, named as a claim and set apart as text that gives no orders.

**What it sends back for:** a departure from the plan, a bug, a helper that exists already, a convention of its own, a change outside the plan, a weakened or missing test, loose types. Not for taste, and not for what the plan did not ask. In a second review it checks first whether the earlier problems are solved, and brings up something new only when it is a bug. Smaller things go into its note to the owner.

**What it may do:** read, search, run the tests. The edit tools are off, Plan desk's tools are not loaded (today a run without them counts as a broken account; not here), and it works in the task's own copy. Afterwards the runner compares the commit and the files with before. If something changed, the runner puts it back as it was handed in, and says so in the log.

**What counts as a verdict:** the fixed fields `ok`, `note`, `problems[] {file, line, what, fix}`. Sent back needs at least one problem. No verdict, or one that does not fit, is a failed try. After three the task comes to the owner, marked **Not reviewed**, with the reason.

**A verdict is about one commit.** The review starts when the builder's process has ended, and names the commit. The server refuses a verdict that comes too late: after a newer hand-in, a message, or **Show it to me now**.

**Where it is kept:** new tables on the server, nothing existing changes. A hand-in: task, number, commit, builder, summary, test steps, result of the tests, time. A review: hand-in, reviewer, verdict, note, problems, time. The runner hands both over through `/runner`; no tool of Plan desk writes a verdict.

**Which tasks:** those a connected runner works on. A runner says in its `hello` that it can review. With an older runner, or none, everything is as today. A task that such a runner has started waits for it, also when its connection is lost: the page says "Waits for the runner on this Mac", with **Show it to me now**. It never slips through as if there were no review.

**Accounts:** plans, reviews and `finish` go to Claude accounts only. When the orchestrator's is at its limit or signed out, the other one takes over; today that happens at a limit only, and any profile could be the one.

**Waiting is told.** Today the reasons why a step does not start (limits, signed out, no free place) stay on the Mac. The runner reports them for these steps.

**A run whose step is gone is stopped.** Today nothing does that. It is needed for reviews, for `finish` and for Antigravity's runs.

**Order:** reviews go before new builds: they are short, and somebody's work waits for them.

## Part 3: Antigravity builds

- A profile has a kind: `claude` or `antigravity`. The one new profile is called `antigravity`, with command and model. The runner tells the server which profiles it has, of which kind, with which models, and the page offers those.
- **It only builds**: the steps `start`, `build` and `fix`. Plans, answers to messages about the plan, checks and reviews stay with Claude. `finish` is the orchestrator's.
- **It does not talk to Plan desk.** The runner starts the work for it on the server, and its prompt has everything: the brief, the pictures as files it may read, the way the repository works. Its answer has fixed fields: `done` or `stuck`, a summary, test steps, and why it is stuck.
- **Before it starts**, the runner runs the project's `setup_command` in the copy, once, and again when the lock file changed, because the agent cannot install anything.
- **The runner commits**, with the first line of the summary. The repository's `.git` stays closed to it: who can write there can have git start a program outside the sandbox the next time the runner or the owner uses it. The copy's own `.git` is a small file that says where the repository is, and the agent can write it. So before the runner uses git there, it checks that the file still leads to the project's repository, and stops if not.
- **What the sandbox does not cover.** It holds while Antigravity works. The project's tests are run by the runner, outside of it, and they contain code Antigravity wrote. That code then has the owner's rights on this Mac, as with Claude's builds today. The review comes after the tests, so it does not prevent this.
- **The owner's tool servers.** Antigravity's runs can call the tool servers the owner has set up in it, and those work outside the sandbox. The runner has to start it without them. How is not proven yet (`--settings` is the likely way, for one run only), so it is the first thing part 3 tries. If it cannot be done, part 3 stops there and the owner decides. The owner's own settings are not changed for it.
- **A message from the owner** while it builds is in its next prompt, and the runner starts that at once. If the message changes the plan, it says `stuck`, and Claude takes over the plan.
- **Stuck, three refused hand-ins, or three failed runs**: `finish` by the orchestrator, who can also change the plan and ask the owner. The page says why.
- **At its limit** it waits, and the page says until when, with **Let Claude build it** beside it. It does not move to Claude by itself: that would spend what this is meant to save.
- **Who suggests it:** Claude hands in the plan with a new field that says who should build and why: Antigravity for bounded work that follows an existing pattern; Claude for core rules, security, money, data schemas, new dependencies and difficult bugs. The owner sees it with the plan and can change it before accepting. Without a suggestion the default builds, which is Claude.

## Rules that stay

- No code before the owner accepted the plan. The exact text each agent gets can be read on the task page.
- Agents never merge, and never push to main.
- The runner deletes no branch. What it takes out of a copy that is not committed is set aside, not thrown away.
- Names of `.env` values may be read, values are never logged or sent.

## What can go wrong, and what happens

| Case | What happens |
|---|---|
| The runner restarts in the middle of a review | The step is still there and starts again |
| The default branch moves on during the review | The runner rebases and runs the tests again. Without a conflict the page says "passed, brought up to date since, tests passed again". With a conflict or failing tests it is a `fix` for the builder and a new review. That does not count as a send-back; the second time in a row it is `finish`. After `finish` it is `finish` again |
| The owner writes while a review runs | The review ends, the message goes to the builder, and what it hands in then is reviewed |
| The owner closes the task, turns the review off, or sets **Run by** to "Me by hand" | The run stops. Unless it is closed, the task comes to the owner, marked **Not reviewed** |
| Every Claude account is at its limit | The review waits, the page says until when, and after an hour the owner is told once |
| The builder tells the reviewer in a file or a comment to pass it | It is text in the change. The reviewer is told so, and that such a text is itself a problem to report |
| A change of thousands of lines | The same review, with a longer limit. The note says which parts were read less closely |

## How it is checked

- Each part test first, with stand-ins for `claude`, `agy` and `gh`, never the network or the owner's projects.
- One real run of each part on a scratch repository: a build that passes, one sent back once, one that ends in `finish`, each with Claude and with Antigravity as builder.
- After part 2, a week of the owner's own tasks before part 3: how often it sends back, how often rightly, and what it costs.

## Left to the builder

Names of tables, routes and files; the exact words of the prompts; where the timeline sits on a phone; how the runner's log names the new steps.
