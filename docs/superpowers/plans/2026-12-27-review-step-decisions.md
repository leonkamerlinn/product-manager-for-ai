# Decisions taken while building the review step

The design is `docs/superpowers/specs/2026-12-27-review-step-design.md`. Where it left something open, this is what was decided, and what it costs if that was wrong.

## Handing in and delivering

| Decision | If it is wrong |
|---|---|
| An older runner, or an older Plan desk, goes on the old way, word for word. | Two ways to keep working for a while. |
| A new hand-in answers the open one, also from a terminal session, and is checked again. "Me by hand" ends it. | A check runs once more than needed. |
| How work is delivered is fixed when it is handed in. When that is not known, you get it as "not pushed". | You press **Try again**. |
| A build without a commit of its own comes to you without a pull request and without a review. | A build that did nothing is not caught by the reviewer. |
| The runner's push does not run the repository's own hooks. The check runs the tests. | A `pre-push` hook that checks something else is passed by. |
| The branch on GitHub is replaced after a rebase only when all of its commits were once on it here. | The builder has to bring foreign commits in first. |
| With several push addresses, or a git setting that leads elsewhere, nothing is pushed. | You push such a project yourself. |
| The runner brings a branch up to date itself. Only conflicts go back to the agent. | A wrong merge without a conflict is found by the tests or not at all. |
| `@name` and `#12` in a pull request's text call nobody and close nothing. | A mention that was meant does not work. |
| The title of a pull request is never changed after it was opened. | It can be out of date. |
| At most three checks or deliveries at once. They take no place of an agent, and a paused runner starts none. | More load on the Mac beside running agents. |
| Builds that wait for a finished task whose work is not on GitHub go on waiting, and say so. | You press **Try again** there first. |
| What the tests leave in a task's copy is put aside under `refs/plandesk/tests/`, without a note. | A file you change in that copy in those minutes is there too, until the next run of the tests. |
| A rebase that is not the runner's is left alone. | A rebase that an agent left open has to be finished by the next agent. |
| Folders of this Mac are replaced in pull requests and in Antigravity's commit messages. | A path that was meant is changed. |

## The review

| Decision | If it is wrong |
|---|---|
| The review is on for every runner that is updated. | More use of the Claude accounts from the first day. |
| It has the time limit of a build, and three tries. Then you get the work marked "Not reviewed", with the reason. | Up to six hours of waiting in the worst case. **Show it to me now** ends it. |
| A verdict "ok" together with problems is no verdict. | One review is paid for again. |
| Commits that come after the check or the review are checked and reviewed again. If you have the task already, it is marked "Not reviewed" instead. | A second review for a small change. |
| What changes in the task's copy during a review, also by you, is put back, kept under `refs/plandesk/review/`, and a note says where. | You take it from there. |
| A review and the finishing go to any other Claude account when the chosen one is at its limit or signed out. A fix waits for its own account. | Another account's limit is used. |
| A review takes a place of `max_active_tasks`. | Fewer builds at the same time. |
| The late notice goes only to browsers where **Notify me** is on. | Without it, only the page says so. |
| Lists say "Building", "Checking", "In review". The board's column keeps "In progress". | Two words for one thing. |
| Only the newest plan's builds are open on the page. | One more click for the earlier ones. |
| The guard refuses unknown `gh` commands to a task's agent. Chats are as before. It is no wall against an agent set on getting around it. | An agent asks for something harmless and is refused. |
| Ordinary Claude builds are not stopped when their step is gone, as before. Reviews, and what Antigravity does, are. | A run goes on for nothing. |

## Antigravity

| Decision | If it is wrong |
|---|---|
| It is off until you switch it on, in a section of its own in Settings. | None. |
| Its commands have no network, pages of the web are closed to it, and so are your tool servers. Its web search has no switch in 1.6.4 and stays open. | What it searches for goes to Google, as what it reads does. |
| `.agents`, `.gemini`, `.claude`, `.mcp.json` and `.git` are closed to it. What it changed there is put back, and Claude takes over. | A build that has to change them goes to Claude. |
| A repository with a link in those folders that leads into its open part goes to Claude every time, so it is never independently checked. | Do not choose Antigravity there. |
| The setup command and the tests run outside of its sandbox with your rights, by what is committed, also when Antigravity wrote it. | A test that does harm would do it before the review. Claude's builds are the same. |
| Every run gets the whole brief. A branch with conflicts goes to Claude for that one step. | Some more use. |
| Who takes over begins to count tries anew. A run that was stopped costs none. | Up to three more tries. |
| "Done" with nothing changed is a failed try at a first build. At a fix it goes back to the reviewer with the reason. | One review more. |
| A setup command that fails starts nothing and uses no try. | The task waits until the command works. |
| A model whose limit is not known counts to either of Antigravity's limits. | It waits although it could go on. |
| A repository that it makes inside of the copy means "could not finish". | Claude does the rest. |
| When something cannot be put back, nobody goes into that copy until it can. | The task stands still and says why. |

## Known and left

- Git LFS: the runner's push does not upload the objects. GitHub refuses, and you see the reason.
- The new app with an old server shows an error on task pages. The server is updated first.
- A runner that is restarted between its own rebase and the push has the work reviewed a second time.
- While Plan desk answers one step of the runner's own with an error, that step is repeated every ten seconds, and only the log says so.
- When Antigravity's work waits for its check, its next fix begins in a new session. It has the whole brief.
- When the tests fail and leave a file too, the agent has to remove it before it hands in again, as before.
- The reason why a review waits stands twice on the page.
- On a phone, the bar with **Accept plan** does not repeat who will build.
- Your tool servers are still started by `agy`. They cannot be called.
- Files that a setup command leaves and git does not ignore are committed with Antigravity's build. A submodule whose commit it moved is not.
- Antigravity's sandbox lets it write into the Mac's folder for temporary files.
- What a failing test prints is shown on the task's page: a test that prints a secret shows it there.
