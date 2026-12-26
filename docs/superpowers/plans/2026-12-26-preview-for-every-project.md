# Preview for every project: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preview starts any project: Claude reads it once and suggests a command, the owner presses Start, and the command is saved when its page is there.

**Architecture:** The runner's program gets one more command, `preview-setup`, that asks the default account's Claude (reading only) and prints a fixed form. In the app, `preview.ts` keeps running the command and showing its page; a new `previewing.ts` decides around it: what is suggested, what was tried, what is saved, what is in the way. It has no Electron in it, so that its rules are tested without a window. What is a database elsewhere is worked out in the runner's code, for both.

**Tech Stack:** Node 24 with types stripped, zod, Electron, React, node-pty, `node:test`, playwright-core.

**Spec:** `docs/superpowers/specs/2026-12-26-projects-github-preview-design.md`, "Part 2" and "For both parts".

## Global Constraints

- Nothing runs and nothing is created before the owner presses Start; a changed command never runs by itself.
- What runs is what was shown: a start names the command it is for, and another one is not started.
- No saved command that never worked. The saved command stays until a new one worked.
- Claude only reads: `--tools Read,Glob,Grep --permission-mode dontAsk --setting-sources "" --strict-mcp-config --mcp-config '{"mcpServers":{}}' --disable-slash-commands --no-session-persistence`, `--model sonnet`, and **never** `--allowedTools`. Limit 5 minutes.
- Values of `.env` files are never shown, logged, stored or sent to Claude; names of variables are.
- Three tries, then it stops. 3 minutes of silence or 15 minutes in all count as failed.
- `trading-algorithms` starts as before: without `dev_address` the first address printed is shown, and nothing times out.
- Tests use stand-ins for `claude` and `gh`, never the network, the owner's `~/.plandesk` or real accounts.
- No owner names, addresses or secrets in code, tests, docs or commits. Plain words, no em dashes. Comments in the style of the files around them.

## Review Focus

1. **An agent's copy is called `chat-3`**: the database Claude names must be the project's, not the folder's. (Task 3)
2. **A local variable for one step only** (`DATABASE_URL=local npm run migrate && npm run dev`): the app itself still reads `.env`, so the owner is told. (Task 2)
3. **A server that answers 503 or 404 while it starts** is not a failure: it counts only when it stays so. (Task 4)
4. **Stop or a second press while something is under way** (Claude reads, the port is looked at, the old app ends): nothing starts afterwards by itself, and nothing starts twice. (Task 5)
5. **A command of several lines** shown and saved in Settings, whose one-line field would join them. (Task 6)

## Files

| File | What it is for |
|---|---|
| `runner/config.ts`, `runner/settings.ts` | the setting `dev_address` |
| `runner/databases.ts` (new) | which variables lead to a database that is not on this Mac; what of an output may leave it |
| `runner/preview.ts` (new) | what Claude is asked, how, and what of its answer is taken |
| `runner/index.ts` | the command `preview-setup` |
| `apps/desktop/src/main/page.ts` (new) | waits for a page; says who has a port |
| `apps/desktop/src/main/preview.ts` | runs a command and shows its page; says how it went |
| `apps/desktop/src/main/previewing.ts` (new) | suggestions, tries, saving, what is in the way |
| `apps/desktop/src/shared/bridge.ts`, `main/calls.ts`, `main/index.ts` | the calls |
| `apps/desktop/src/renderer/PreviewPane.tsx`, `PreviewSetup.tsx` (new), `Settings.tsx`, `styles.css` | the screens |
| `tests/support/fake-claude.ts`, `apps/desktop/tests/support/desk.ts` | the stand-in answers `preview-setup` |

---

### Task 1: The setting `dev_address`

**Files:** Modify `runner/config.ts`, `runner/settings.ts`, `README.md:186`. Test `tests/runner-config.test.ts`, `tests/runner-settings.test.ts`.

**Interfaces:** Produces `RepoConfig.dev_address?: string`; `onThisMac(address: string): boolean` in `runner/config.ts` (http or https, host `localhost`, `*.localhost`, `127.*` or `[::1]`).

- [ ] **Step 1: Failing tests.** `dev_address` loads and is set with `set repos.shop.dev_address http://localhost:4200`; `--default` takes it out; `https://example.com`, `localhost:4200` and `file:///x` are refused with `repos.shop.dev_address must be the address of a page on this Mac, like http://localhost:3000.`; `http://localhost.example.com` is refused.
- [ ] **Step 2: Run** `node --disable-warning=ExperimentalWarning --test tests/runner-config.test.ts tests/runner-settings.test.ts`. Expected: the new ones FAIL.
- [ ] **Step 3: Implement**, and name it in the README's table.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: a project can say where its page is`.

### Task 2: A database that is not on this Mac

**Files:** Create `runner/databases.ts`. Test `tests/runner-databases.test.ts`.

**Interfaces:** Produces

```ts
/** `file`: in the folder, null for the command itself. `name`: null for an address that no variable holds. `id` changes with the file, or the command. */
export interface Elsewhere { file: string | null; name: string | null; id: string }
export function databasesElsewhere(folder: string, command: string): Elsewhere[];
export function namesLocalDatabase(command: string): boolean;
/** Every file in the folder, without those of packages, builds and git. */
export function filesOf(folder: string): string[];
/** Without the passwords in addresses and the values that the folder's env files keep under names like KEY, SECRET, TOKEN and PASSWORD. */
export function withoutSecrets(text: string, folder: string): string;
```

Rules the tests pin:

- Env files: `.env`, `.env.*`, `*.env`, `.envrc`, `.dev.vars`, also in subfolders; not `.env.example`, `.sample`, `.template`, `.dist`, not in `node_modules`, `.git`, `dist`, `build`, `.venv`, `vendor`, `target`, `.next`.
- A database's address: `postgres`, `postgresql`, `mysql`, `mariadb`, `mongodb`, `mongodb+srv`, `redis`, `rediss`, each also with a driver (`postgresql+asyncpg://`) or `jdbc:` before it. Also a host alone under `DB_HOST`, `DATABASE_HOST`, `PGHOST`, `POSTGRES_HOST`, `MYSQL_HOST`, `MONGO_HOST`, `REDIS_HOST`.
- On this Mac: `localhost`, `*.localhost`, `127.*`, `::1`, `0.0.0.0`, `host.docker.internal`, no host, a socket's path. Elsewhere: everything else, also `?host=/cloudsql/…`, one of several hosts, and a host in a variable that the file does not give.
- The command settles a variable when it `export`s it with a value that leads nowhere else (an empty one too), or when it is one single step with the variable before it. A variable given to one step of several settles nothing.
- An address elsewhere in the command itself is named too, with its variable or `name: null`.

- [ ] **Step 1: Failing tests**, one for each rule above, and: no result or error holds a value of the file; the `id` is the same for the same file in two folders and another one after the file changed.
- [ ] **Step 2: Run** `node --disable-warning=ExperimentalWarning --test tests/runner-databases.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** `id`: `file`, `name` and 16 characters of the SHA-256 of the file's (or the command's) text.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: what leads to a database that is not on this Mac is known by name`.

### Task 3: Asking Claude how a project starts

**Files:** Create `runner/preview.ts`. Modify `runner/index.ts`, `tests/support/fake-claude.ts`. Test `tests/runner-preview.test.ts`.

**Interfaces:** Consumes Task 2. Produces

```ts
export interface PreviewAnswer { found: boolean; summary: string; creates: string[]; command: string; address: string; reason: string }
/** `last`: the third one failed. Claude then only says what is wrong. */
export interface Tried { command: string; address: string | null; happened: string; output: string; last: boolean }
export function howItStarts(driver: DriverConfig, o: { project: string; folder: string; tried: Tried | null; signal?: AbortSignal; timeoutMs?: number }): Promise<PreviewAnswer>;
```

The command: `preview-setup <project> <folder> [--tried <file>]`, `<file>` a `Tried` as JSON; it prints a `PreviewAnswer` as its last line. SIGTERM ends Claude too. Refused for an agent, like `clone`.

The prompt is the proved one (see the spec's "Proved before building on it"), with: the project's name and that the database is named after it; the shell that runs it; what is on this Mac, asked with the owner's login shell; whether Postgres answers on 127.0.0.1:5432 and what this user may do there without a password; the names from `databasesElsewhere`, each "to be set with `export` at the start"; and for a try the command, what happened and the last 6000 characters of the output, through `withoutSecrets`.

- [ ] **Step 1: Failing tests** with the stand-in (it records its arguments and folder, and answers `structured_output`): the arguments are those of the Global Constraints and hold no `--allowedTools`; every file of `secretPaths(filesOf(folder))` is denied by its path and `.env.example` is not; the prompt names `DATABASE_URL` and not its value; the project's name is in it although the folder is `chat-3`; a try's output goes without a password; an address that is not `onThisMac`, an empty command or no form at all gives "Claude's answer could not be used: …"; a slow one gives "Claude took longer than 5 minutes" (as the limit is); SIGTERM leaves no `claude` behind; an agent is refused.
- [ ] **Step 2: Run** `node --disable-warning=ExperimentalWarning --test tests/runner-preview.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Prove the refusal with the real CLI** in a scratch folder with made-up secrets in `.env`, `.env.staging`, `apps/api/.env`, `server.key`, `secrets.yml` and `.env.example`: Read, Grep over the folder, and a path around each. Expected: only `.env.example` is read.
- [ ] **Step 6: Commit** `feat: the runner can ask Claude how a project starts`.

### Task 4: Waiting for a page, and who has its port

**Files:** Create `apps/desktop/src/main/page.ts`. Modify `apps/desktop/src/main/preview.ts`. Test `apps/desktop/tests/page.test.ts`.

**Interfaces:** Produces

```ts
/** `status`: what it answers with when that is 400 or more, and stays so. */
export type Waited = { there: true; status: number | null } | { there: false; why: string };
export function waitForPage(o: { address: string; heard: () => number; signal: AbortSignal; ms?: { every?: number; silent?: number; most?: number; poor?: number } }): Promise<Waited>;
export function portOf(address: string): number;
/** Null when nobody has it. */
export function whoHas(port: number): Promise<{ name: string; pid: number | null } | null>;

// preview.ts
export interface AppState { state: 'starting' | 'running' | 'ended'; url: string | null; output: string; status: number | null; failed: string | null }
start(key: string, what: { command: string; address: string | null }, cwd: string): Promise<void>;
state(key: string): AppState | null;
previews(window, onChange: (key: string, app: AppState | null) => void)
```

Usual times: every 500 ms, silent 180 000, most 900 000, poor 10 000. Sentences: "It ended with exit code 1 before its page was there.", "Nothing answered at http://localhost:4200, and it printed nothing for 3 minutes.", "Nothing answered at http://localhost:4200 in 15 minutes."

- [ ] **Step 1: Failing tests** with real servers on free ports: a page that comes late; 302 counts as there; 503 and then 200 is there with `status: null`; 500 that stays is there with `status: 500`; silence fails, and output puts it off; the most fails also while it prints; a signal ends the waiting; `whoHas` names this process's own server, on 127.0.0.1 and on ::1, and gives null for a free port.
- [ ] **Step 2: Run** `node --disable-warning=ExperimentalWarning --test tests/page.test.ts` in `apps/desktop`. Expected: FAIL.
- [ ] **Step 3: Implement** `page.ts`, and `preview.ts` on it: with an address it waits for that; without one all is as before. A start that failed ends what still runs.
- [ ] **Step 4: Run again**, and `npm run -s typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** with Task 5: until then nothing calls it.

### Task 5: Suggestions, tries and what is in the way

**Files:** Create `apps/desktop/src/main/previewing.ts`. Modify `apps/desktop/src/shared/bridge.ts`, `apps/desktop/src/main/calls.ts`, `apps/desktop/src/main/index.ts`. Test `apps/desktop/tests/previewing.test.ts`.

**Interfaces:** Consumes Tasks 2, 3 and 4. Produces in `bridge.ts`

```ts
/** A command that is not saved: Claude's, or one typed by the owner. */
export interface Suggested { command: string; address: string | null; summary: string; creates: string[]; marks: string[]; sharesDatabase: boolean }
export interface PreviewState {
  state: 'none' | 'reading' | 'found' | 'off' | 'starting' | 'running' | 'ended';
  command: string | null; address: string | null; url: string | null; output: string;
  /** What is wrong, or why there is nothing to start. */
  said: string | null;
  suggested: Suggested | null;
  /** The project has a command that worked. */
  saved: boolean;
  elsewhere: Elsewhere[];
  /** Another preview that has the port, in words. */
  inTheWay: string | null;
  status: number | null;
}
preview(place): PreviewState
setUpPreview(place): void
changePreview(place, o: { command: string; address: string | null }): void
startPreview(place, o: { command: string; anyway?: string[]; instead?: boolean }): void
keepPreview(place): void
dropPreview(place): void
stopPreview(place): void
```

Rules the tests pin, with a stand-in for the app that runs and for Claude:

- `setUp` reads, then `found`; nothing was started or saved. Nothing to start: `none`, with the reason in `said`.
- Started and there: saved with its address, `suggested` is null. Before that nothing is saved.
- Failed: Claude is asked with the command, what happened and the output, `last: false`; its new command waits in `found`. After the third failure it is asked with `last: true`, the state is `ended` with its words in `said`, and nobody is asked any more by itself. Claude that cannot answer: `ended`, with what happened and why Claude could not.
- A command typed by hand that fails asks nobody by itself. `setUp` after it tells Claude what happened and has three tries of its own.
- A page with status 500: not saved until `keep`; `setUp` then ends the app and counts as a failed try.
- `start` with another command than the one there now starts nothing. With a database elsewhere it starts nothing until `anyway` names all of them; that is remembered over a new start of the app, until the file changes.
- A taken port starts nothing: `said` is "Port 4200 is taken by node (process 123), so nothing was started."; a preview of this app is named in `inTheWay`, and `instead` ends it first. Its own old app is ended before the port is looked at.
- `stop` while Claude reads ends the reading and gives back what was there before; `stop` while a suggested command starts gives `found` again; `stop` while the port is looked at starts nothing.
- `drop` goes back to the saved command, or to `none`.
- A folder that is gone, and the end of the app, end the readings too.
- `marks`: "It names an address that is not on this Mac: example.com.", "It uses sudo.", "It deletes files (rm)."; none for `npm run dev`, `--rm`, `http://localhost:3000` or `confirm`.

- [ ] **Step 1: Failing tests**, one for each rule.
- [ ] **Step 2: Run** `node --disable-warning=ExperimentalWarning --test tests/previewing.test.ts` in `apps/desktop`. Expected: FAIL.
- [ ] **Step 3: Implement**, and the calls on it. The answers to "Start anyway" are ids in `preview-allowed.json` in the app's own folder.
- [ ] **Step 4: Run** `npm test` and `npm run -s typecheck` in `apps/desktop`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: a suggested command is tried, mended three times at most, and saved when its page is there`.

### Task 6: The screens

**Files:** Create `apps/desktop/src/renderer/PreviewSetup.tsx`, `apps/desktop/tests/app/preview.test.ts`. Modify `PreviewPane.tsx`, `Settings.tsx`, `styles.css`, `apps/desktop/tests/support/desk.ts`, `README.md:252`.

**Interfaces:** Consumes Task 5's calls.

The words of the spec's two sketches, and: "Claude is reading the project" with **Stop**; "It did not start. Claude is looking at what it printed." after a failure; **Start anyway** with "`.env` sets DATABASE_URL to a database that is not on this Mac."; **Stop that one and start this**; over a page with an error "The page answers with an error (500)." with **Keep this command** and **Let Claude fix it**; for a shared database "All copies of this project use this database, yours and the agents'."; **Set up again…** beside Start; **Go back** wherever a saved command waits. In Settings the command is a field of as many lines as it has, and "Its page" is beside it.

- [ ] **Step 1: Failing app tests** in the real window with a stand-in `claude`: set up, look, start, saved, and started again without Claude; nothing runs before Start; three failures and the explanation; Stop while it reads; a command by hand; a database elsewhere and Start anyway once; a page with 500 kept; another preview that has the port; nothing to start; a command of three lines that stays three lines after Settings are saved.
- [ ] **Step 2: Run** `npx electron-vite build` and `node --disable-warning=ExperimentalWarning --test --test-timeout=90000 tests/app/preview.test.ts` in `apps/desktop`. Expected: FAIL.
- [ ] **Step 3: Implement**, with the look of the app as it is.
- [ ] **Step 4: Run again**, and look at every screen in light and dark, 900 and 1500 px wide (`PLANDESK_SHOTS`). Expected: PASS, nothing cut off.
- [ ] **Step 5: Commit** `feat: Preview can be set up by Claude, for any project`.

### Task 7: On real projects

- [ ] **Step 1:** Temporary clones and a scratch home, not the owner's: set up the two projects that need it and the one without code, through `previewing.ts` and the real CLI. Expected: both pages answer within three tries, "nothing to start" for the third, no tracked file changed, nothing left running after Stop.
- [ ] **Step 2:** The saved command of the project that works today: `databasesElsewhere` names nothing (looked at by name, never by value), and it is not started.
- [ ] **Step 3:** The whole suite, both typechecks, the web build, all app tests. Then the final review.
