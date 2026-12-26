# Projects and GitHub (Part 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project whose folder is gone says so and can be cloned from GitHub, pointed at its new folder, or deleted for good; projects come from GitHub and go to it with a button.

**Architecture:** The server gets one owner's call that deletes a project. The runner holds the steps of a project whose folder is gone, keeps a note of each project's folder and GitHub name, takes agents' old copies apart from a new clone, and gets four commands (`github`, `clone`, `locate`, `publish`) that the Mac app starts. The app shows the screen, runs the delete in a safe order with a journal on disk, and adds the GitHub pages.

**Tech Stack:** Node 24 (TypeScript run directly, `node --test`), SQLite (`node:sqlite`), Express 5, Electron 45, React 19, `gh` 2.81.

**Spec:** `docs/superpowers/specs/2026-12-26-projects-github-preview-design.md`, Part 1 and "For both parts". Part 2 (Preview) gets a plan of its own when Part 1 is done.

## Global Constraints

- The repository is public: no names, addresses or secrets of the owner in code, tests or commits.
- Tests first; a stand-in `gh` and stand-in `claude` only, never the network, never the owner's `~/.plandesk`, Trash or GitHub.
- No MCP tool, no runner token and no call on `runner.sock` clones, publishes, locates or deletes a project. The four commands refuse when `PLANDESK_HOOKS` or `PLANDESK_CHAT` is in the environment.
- Plan desk never reads, prints or stores the GitHub token.
- Published repositories are always private. GitHub repositories are never deleted, renamed or changed.
- Nothing half done stays: no partial folder, no config entry without a folder.
- Copies that hold work are moved, never deleted, by the runner; by a delete they go to the Trash.
- Wording of the screens as in the spec. Plain words, no em dashes. Comments in the style of the files around them.
- Work on branch `feature/projects-github` in its own worktree. `main` is the owner's.

## Review Focus

- **Names that begin alike:** deleting `shop` must leave the copies and set-aside folders of `shop-2` and `shop-2026-01-01` alone. (Task 6)
- **A disk that is unplugged and comes back:** the project is missing meanwhile, and nothing is set aside when it returns. (Task 3)
- **Offline or signed out in the middle of a delete:** the project's settings are back exactly as they were, in the same place in the list. (Task 6)
- **The app quits or crashes while it clones or deletes:** no partial project folder is taken for a project, and a delete is finished or undone at the next start. (Tasks 4, 6)
- **A second Mac serves the project too:** the delete is refused and names that Mac. (Task 1)

---

### Task 1: The server deletes a project

**Files:** Modify `server/domain/tasks.ts`, `server/api.ts`, `web/src/api.ts`. Test: `tests/deleteProject.test.ts` (new).

**Interfaces — Produces:**
- `domain.projectDeletion(name: string): { exists: boolean; tasks: number; unfinished: number; served_by: string | null }` (`unfinished`: status neither `done` nor `closed`; `served_by`: host of the connected runner that serves it; unknown name: `exists: false`, zeros, `served_by` still filled)
- `domain.deleteProject(name: string, tasks: number): { deleted: number }`
- `GET /api/projects/:name/deletion` → the first; `DELETE /api/projects/:name?tasks=<n>` → the second
- `api.projectDeletion(name)` and `api.deleteProject(name, tasks)` in `web/src/api.ts`

- [ ] Write `tests/deleteProject.test.ts`, domain and HTTP:
  - `a project goes with its tasks in every status, their pictures and what links them`: tasks draft, planning with a question and an answer, plan_accepted on hold for a task of another project, in_progress with comments, needs_review with test steps, screenshots and results, done, closed; after `deleteProject('alpha', 7)`: every table that has `task_id` has no row of them, the uploads folder holds only the other project's file, the other project's tasks are unchanged, `PRAGMA foreign_key_check` is empty.
  - `the wrong number of tasks deletes nothing`: `deleteProject('alpha', 6)` throws `invalid_state` with `/7 tasks/`; also for a missing or non-numeric `tasks` over HTTP (400).
  - `a project that a connected runner serves is not deleted, and the refusal names the Mac`; after the runner's hello without it, or 90 s of silence, it is.
  - `a number that was given out is not given again`: create 3, delete the project, create in another project → 4; the same after `deleteTask` of the newest draft; and after closing and opening the database file again.
  - `projectDeletion` for a project with 3 tasks of which 1 done → `{exists: true, tasks: 3, unfinished: 2, served_by: null}`; unknown → `exists: false`.
  - `only the owner's sign-in reaches it`: public mode without a cookie → 401; with a runner's or MCP token → 401; no MCP tool's name contains `delete`.
  - `registering the name again makes a new, empty project`.
- [ ] Run `node --test tests/deleteProject.test.ts` → fails with `deleteProject is not a function`.
- [ ] Implement. `createTask` inserts with an explicit id, `max(MAX(tasks.id), app_meta.last_task_id) + 1`; `deleteTask` and `deleteProject` write `last_task_id` first, in the same transaction. Files are unlinked after the commit. `emit(null, project.id)`.
- [ ] The new test, `tests/domain.test.ts`, `tests/runner-domain.test.ts`, `tests/auth.test.ts` pass. Commit `feat: a project can be deleted with everything in it, by the owner only`.

### Task 2: The runner waits for a folder that is gone, and remembers where projects are

**Files:** Create `runner/places.ts`. Modify `runner/worktree.ts`, `runner/loop.ts`, `runner/chat/chats.ts`. Test: `tests/runner-places.test.ts` (new), `tests/runner-missing.test.ts` (new).

**Interfaces — Produces:**
- `runner/worktree.ts`: `repoIsThere(path: string): boolean` (the folder is there and it, or a folder above it, has `.git`)
- `runner/github.ts` is not needed yet; `nameOnGitHub(address: string): string | null` moves from `apps/desktop/src/main/git.ts` to `runner/worktree.ts`, and the app imports it from there
- `runner/places.ts`: `interface Place { path: string; github: string | null }`; `readPlaces(home): Record<string, Place>`; `notePlace(home, project, place: Place): void` (writes only when it differs; aside and moved in); `forgetPlace(home, project): void`; `lookAtPlaces(home, config): Promise<void>` (notes each project whose repository is there; a project whose folder is gone keeps its note)
- `runner/loop.ts`: `awayReason(project: string): string` = `The folder of ${project} is not on this Mac.`

- [ ] Tests, with the runner in `tests/support/world.ts`:
  - `a task of a project whose folder is gone waits, uses no attempt and reports no problem`: move the repository away, `sync()` → runtime `waiting`, `attempts` 0, detail `The folder of alpha is not on this Mac.`, `problems()` empty, the stand-in never started; move it back, `sync()` → it runs.
  - `the same for a folder that is there and has no git`.
  - `places are noted while the folder is there, and stay when it is gone`: remote `git@github.com:someone/alpha.git` → `{path, github: 'someone/alpha'}`; after removing the folder and after `remove` the note is the same. A broken `places.json` reads as empty.
  - `how the work is handed in is asked again`: the folder comes back with a GitHub remote where it had none → the next hello says `pr`; while the folder is gone the last answer stays.
  - `a chat of such a project takes no message`: `create` and `send` throw the same sentence, and the message is not in the chat.
- [ ] They fail. Implement: `doSync` puts the reason into `held` for every item of a missing project; `projects()` asks `deliveryOf` at every hello (no cache of the answer while the folder is there); `lookAtPlaces` at start, on a new config and at every tidy. A change in which folders are there makes a hello.
- [ ] Pass; `tests/runner-loop.test.ts`, `runner-delivery`, `runner-chats` pass. Commit `feat: the runner waits for a project whose folder is gone, and remembers where each project is`.

### Task 3: Agents' old copies never touch a new clone

**Files:** Create `runner/oldCopies.ts`. Modify `runner/worktree.ts`, `runner/run.ts`, `runner/loop.ts`, `runner/chat/chats.ts`, `runner/local/server.ts`. Test: `tests/runner-old-copies.test.ts` (new).

**Interfaces — Produces:**
- `runner/oldCopies.ts`:
  - `type CopyState = 'ours' | 'moved' | 'foreign' | 'none'`; `copyState(repoPath: string, copy: string): Promise<CopyState>`. `ours`: the copy's `.git` names an entry under this repository's `worktrees/` whose `gitdir` names the copy. `moved`: this repository has an entry for the copy and the copy's `.git` names another place. `foreign`: the copy's `.git` is there and this repository has no entry for it. `none`: no copy, or no `.git` in it.
  - `settleCopy(o: { home: string; project: string; repoPath: string; copy: string }): Promise<string | null>`: repairs a `moved` one, moves a `foreign` one to `<home>/set-aside/<project>-<YYYY-MM-DD>/<name>` (`-2`, `-3` when taken) with `.git` renamed to `.git-of-the-deleted-folder` **before** the move, takes its `.branch` note away, and gives the new place; else null.
  - `repairCopies(home, project, repoPath): Promise<void>` for every copy of the project.
- `ensureWorktree` and `ensureChatWorktree` call `settleCopy` first, inside the repository's lock, and give `setAside: string | null` besides what they gave.
- `ensureWorktree(req & { hasWork: boolean })` throws `class WorkGone extends Error { setAside: string }` when it set a copy aside, `hasWork` is true and `origin/<recorded or noted branch>` is not there.
- `RunOutcome` gets `fresh: string | null` (set aside to there; no agent was started; the next run needs a new session) and `workGone: string | null`.
- `Runner.stoppedByOwner(): number[]` stays, with these tasks in it; new `Runner.lostWork(): number[]`; `GET /state` gets `lost: number[]`. `stopped.json` values are a key or `{ key, why }`.

- [ ] Tests with real git:
  - `a commit in a set-aside copy reaches no branch`: clone A, copy `task-5` with a commit, delete A, clone again to the same path, `ensureWorktree` for 5; `git commit` in the old copy fails with `not a git repository`; the new copy's branch and the repository's branches are as before.
  - `the files of the old copy are all there`, committed and not, in `set-aside`; the set-aside folder is not overwritten by a second one of the same day.
  - `a repository that was only moved keeps its copies`: rename the folder, change the path, `ensureWorktree` → same branch, same uncommitted file, `setAside` null.
  - `a disk that comes back`: rename the repository away and back → nothing is set aside.
  - Loop: `a task with its branch on the remote goes on in a new session` (session id differs, `resumed` false, no attempt used); `a task whose work is gone waits for the owner`: state `waiting`, detail `Its work was only in the deleted folder. The files are in <path>. Start it to build it again.`, not started by further syncs nor by a new runner on the same home, `startRun(id)` starts it in a new session; `a task that was only planned goes on`.
  - Chat: `a chat goes on in a new copy, says where its old files are and tells the agent`; keep and discard in an old copy before that are refused in words.
  - `tidy` sets the old copy of a finished task aside instead of failing at it each time.
- [ ] They fail; implement; they pass with `runner-worktree`, `runner-loop`, `runner-chats`, `runner-local`. Commit `fix: an agent's copy of a deleted repository is set aside before a new clone is used`.

### Task 4: GitHub commands: account, repositories, clone, locate

**Files:** Create `runner/github.ts`, `runner/clone.ts`. Modify `runner/index.ts`, `runner/settings.ts`, `runner/guard.ts` (export `startedByAgent`), `tests/support/fake-gh.ts`. Test: `tests/runner-github.test.ts` (new), `tests/runner-clone.test.ts` (new).

**Interfaces — Produces:**
- `runner/guard.ts`: `startedByAgent(env = process.env): boolean`
- `runner/github.ts` (all take `gh = 'gh'` last): `type Account = { ok: true; login: string } | { ok: false; why: 'missing' | 'signed-out' | 'unreachable'; said: string }`; `account(gh)`; `interface Repository { name: string; private: boolean; pushed_at: string | null }`; `repositories(gh): Promise<Repository[]>` (own, shared, organizations'; newest first); `find(name, gh): Promise<Repository[]>` (repository name equal, letter case ignored); `owners(gh): Promise<string[]>` (the login first, then the organizations); `run(program, args, o: { cwd?; signal?; timeout? }): Promise<string>` (own process group, standard input closed, `GH_PROMPT_DISABLED=1`, `GIT_TERMINAL_PROMPT=0`, `SSH_ASKPASS_REQUIRE=force`, `SSH_ASKPASS=/usr/bin/false`; ended as a group on `signal`)
- `runner/clone.ts`: `cloneInto(o: { repository: string; target: string; gh?: string; signal?: AbortSignal }): Promise<void>` through `<parent>/.<name>.plandesk-clone`; `cloneProblem(target): string | null`
- `runner/settings.ts`: `withRepo(config, project, repo, at?: number): RunnerConfig` (keeps the other fields of an entry that is there; `at`: its place in the list), `withoutRepo` as it is
- Commands, each printing one JSON line last:
  - `github [--repositories | --find <project>]` → `{ account, repositories? }`
  - `clone <owner/name> <folder> [--project <name>]` → `{ project, path }`
  - `locate <project> <folder> [--anyway]` → `{ project, path }` or `{ other: { folder: 'x/y', project: 'a/b' } }`, which changes nothing

- [ ] Extend the stand-in `gh`: `auth status`, `api user/repos`, `api user/orgs`, `repo clone <owner/name> <folder>` from a local bare repository (`repository(name, { from, private })`), slow (`slow()`), signed out.
- [ ] Tests: the account in its three wrong states and the right one; repositories in order with two pages; `find` ignores letter case and gives several; clone serves the project with `path`, notes the place, keeps `test_command` and `dev_command` of an entry that is there; a target with files, a file at the target, a parent that is not there, a name another project has: refused, nothing made; a failed clone and one that is ended with SIGTERM leave neither the target nor the hidden folder, and no config entry; a hidden folder left by a crash is taken away first; an empty folder at the target is used; `owner/name` that starts with `-` or is no `owner/name` is refused; locate: no repository, another repository on GitHub (`other`, and nothing changed), `--anyway`, a folder with another name keeps the project's name and says so, a project that was taken out is added again, copies are repaired; every command refuses with `PLANDESK_HOOKS` set, and says `Only you can do this, in Plan desk.`
- [ ] Fail → implement → pass with `runner-cli`, `runner-settings`, `runner-guard`, `runner-doctor`. Commit `feat: the runner's program clones from GitHub and finds a project's folder again`.

### Task 5: Publish to GitHub

**Files:** Create `runner/publish.ts`. Modify `runner/index.ts`, `runner/secretFiles.ts`, `tests/support/fake-gh.ts`. Test: `tests/runner-publish.test.ts` (new).

**Interfaces — Produces:**
- `runner/secretFiles.ts`: `secretPaths(files: string[]): string[]` (names a secret file; not `.env.example`, `.env.sample`, `.env.template`, `.env.dist`)
- `runner/publish.ts`: `lookBeforePublish(o: { home; project; path; gh? }): Promise<PublishLook>` with `interface PublishLook { owners: string[]; branch: string; commits: number; uncommitted: number; secrets: string[]; created: string | null }`; `publish(o: { home; project; path; owner: string; gh? }): Promise<{ name: string; url: string }>`
- `places.json` entries may have `created?: string`: the repository was made and nothing is pushed yet
- Command `publish <project> --look` and `publish <project> --owner <owner>`

- [ ] Tests: a private repository is made with `--private` and has the branch's commits; `origin` is set and the branch follows `origin/main`; the next `deliveryOf` says `pr`; the project's hooks do not run; one with an `origin`, without a commit, or on no branch: refused in words; a push that fails leaves no `origin`, says `The repository someone/alpha was created, and the push failed: …`, and the second try makes no second repository; a name that is taken: refused, nothing changed; `secrets` finds a file that was committed and deleted later; an agent's shell is refused.
- [ ] Fail → implement (create → note `created` → push to the address → `remote add` → fetch, upstream, `remote set-head` → take the note away) → pass. Commit `feat: a project on this Mac can be published to GitHub, privately`.

### Task 6: The app's main process: missing projects, clone, delete

**Files:** Create `apps/desktop/src/main/projects.ts`, `apps/desktop/src/main/deleting.ts`. Modify `src/shared/bridge.ts`, `src/main/calls.ts`, `src/main/runner.ts`, `src/main/index.ts`, `src/main/git.ts`. Test: `apps/desktop/tests/projects.test.ts`, `apps/desktop/tests/deleting.test.ts` (new).

**Interfaces — Produces (bridge):**
```ts
export interface Away {
  /** `gone`: in the settings, its folder is not there. `removed`: taken out, its folder is still there. `elsewhere`: not on this Mac. */
  why: 'gone' | 'removed' | 'elsewhere';
  /** Where it was, or where it would go. */
  path: string;
  /** On GitHub, as noted. */
  github: string | null;
}
export type Account = …; export interface Repository { … }  // from runner/github.ts
export interface Deletion { tasks: number; unfinished: number; chats: number; copies: boolean; problem: string | null }
// RunnerView: `projects` are those whose folder is there; new `missing: string[]`; new `cloning: string[]`; new `lost: number[]`
away(project: string): Away | null;
gitHub(o: { repositories?: boolean; find?: string }): { account: Account; repositories?: Repository[] };
cloneProject(o: { repository: string; project: string | null; folder: string | null; name: string | null }): string; // the project's name
cancelClone(project: string): void;
locateProject(project: string, folder: string | null, anyway?: boolean): { project: string; renamed: boolean } | { other: { folder: string; project: string }; folder: string } | null;
deletion(project: string): Deletion;
deleteProject(project: string, tasks: number): string;
publishLook(project: string): PublishLook;
publish(project: string, o: { owner: string; branch: string; head: string }): { name: string; url: string };
```
- `RunnerLink.command(args, o?: { signal?: AbortSignal })`
- `deleting.ts`: `deleteProject(o: { home; name; tasks; server: { look(name); remove(name, tasks) }; takeOut(name): Promise<void>; chats(): Chat[]; closeChat(id): Promise<void>; trash(path): Promise<void>; waitMs?; log? }): Promise<string>`; `finishDeletes(same): Promise<void>` at the app's start; journal `<home>/deleting.json` `{ name, at, repo, tasks, step: 'server' | 'clean' }[]`

- [ ] Tests (node, with stand-ins for the server and the Trash): the order `check → take out → wait until the server says nobody serves it → delete → close chats → trash`; each check that is in the way changes nothing (old server: `Update Plan desk's server first.`; another number: the new number; a chat with an agent at work; another Mac serves it); the server refuses, is offline, or answers 401 → the entry is back with every setting **in its old place**, and the journal is empty; a crash after the take-out and before the delete → at the next start the entry is back when the server still has the project, else the cleaning is done; what the Trash refuses stays in the journal and is done at the next start; `shop` leaves `shop-2`, `shop-2026-01-01` and their set-aside folders; `away` for the three kinds and for a project taken out before notes existed (the usual folder plus its name).
- [ ] Fail → implement → pass; `npm run typecheck` in `apps/desktop`. Commit `feat: the app clones, finds and deletes projects in an order that loses nothing`.

### Task 7: The app's screens for a project that is not there

**Files:** Create `apps/desktop/src/renderer/Away.tsx`, `apps/desktop/src/renderer/DeleteProject.tsx`. Modify `Sidebar.tsx`, `App.tsx`, `TaskPane.tsx`, `ChatPane.tsx`, `Composer.tsx`, `RightPane.tsx`, `desk.ts`, `styles.css`. Test: `apps/desktop/tests/app/projects.test.ts` (new; its own app, so it runs beside `editor.test.ts`), `tests/support/desk.ts` (a second and third project, the stand-in `gh` on the program's PATH).

**Interfaces — Consumes:** Task 6's calls. **Produces:** `<AwayPage project>`, `<AwayStrip project>`, `<AwaySmall project>`, `useAway(project: string | null): Away | null | undefined`.

- [ ] Tests in the real app: a folder that goes away while the app is open greys the project within 10 s (`Folder not found`), the page shows the three buttons, Files, Changes, Terminal and Preview say it in small, the chat's box is off with the reason, New chat does not offer it; putting the folder back brings everything back without a click; a project with tasks keeps its board under the strip; Clone shows `Cloning…` with Cancel, Cancel leaves no folder, a second Clone brings it back with its settings; a project taken out in Settings offers `Add it again`; the delete dialog says how many tasks, how many not finished, chats and copies; `Go back` changes nothing; Delete takes it out of the list and off the server; a server that refuses shows its words in the dialog and the project is as it was; a task whose work is gone offers `Build it again`.
- [ ] Fail → implement → pass. Look at the screens in light and dark, at 900 px and 1500 px. Commit `feat: a project whose folder is gone says so, and can be cloned, found or deleted`.

### Task 8: From GitHub, Publish and the GitHub line

**Files:** Create `apps/desktop/src/renderer/FromGitHub.tsx`, `apps/desktop/src/renderer/Publish.tsx`. Modify `NewProject.tsx`, `Settings.tsx`, `Changes.tsx`, `route.ts`. Test: `apps/desktop/tests/app/projects.test.ts`, `apps/desktop/tests/route.test.ts`.

**Interfaces — Produces:** route `{ page: 'new-project'; from: 'here' | 'github' }`, `to.fromGitHub = '#/new-project/github'`; `<PublishButton project>`.

- [ ] Tests: the list shows name, private or public, last change, and filters while typing; one that is on this Mac says so and opens; Clone and add opens the project's new chat; a name that is taken asks for another; signed out and not installed show the command and `Check again`; Settings shows `Signed in as someone, with the GitHub CLI`; Publish shows the branch, commits, uncommitted files, owners and secret files, and `Publish anyway` with those; a push that failed shows the words and `Try again`; the button is gone after it.
- [ ] Fail → implement → pass; look at the screens. Commit `feat: projects come from GitHub and go to it with a button`.

### Task 9: On real projects, and the release

- [ ] With a scratch home and the real `gh`: `clone` the real `old-website` into the scratchpad, `locate` it after a move. Nothing of the owner's is touched.
- [ ] All tests of the root and of `apps/desktop`, typecheck of both, `npm run build`.
- [ ] A fresh reviewer on the whole branch; fix what it finds; run everything again.
- [ ] README of `apps/desktop` and the runner's usage text name the new commands. Commit. **Ask the owner before the merge to `main`: it deploys the server.** Then build the app, restart the runner and reopen the app.
