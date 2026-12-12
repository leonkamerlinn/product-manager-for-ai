# Phase 1 additions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Executor agents cannot push to main or merge; each account runs with chosen tool servers; the task page shows a live feed of the runner's runs and a git view of the task's worktree.

**Architecture:** The runner writes one settings file per run (gate hook, Bash guard hook, thinking summaries, allowed MCP servers) and gives the run an environment that points git at runner-owned hooks. While the CLI streams, the runner turns events into short entries and git snapshots and sends them to two new `/runner` routes; the server stores them in two new tables and tells only `/api/events` listeners; the task page reads and shows them.

**Tech Stack:** Node 24 + Express 5 + `node:sqlite` + React 19 (TypeScript, no build step for server and runner), `node:test`; Swift 6.2 package with Swift Testing.

**Spec:** `docs/superpowers/specs/2026-12-12-phase-1-additions-design.md`

## Global Constraints

- No new dependency in `package.json`; the Swift package keeps none.
- Schema: `CREATE TABLE IF NOT EXISTS` only, no migrations.
- Every state change and its guard lives in `server/domain/tasks.ts`; the agent feed is never part of what an agent reads (`render.ts` stays the only writer for agents).
- The menu bar app never talks to Plan desk. Swift: no `@State`, `@Bindable`, `@Environment`, `@FocusState` (command line tools build).
- `bypassPermissions` is never a default and `set` never chooses it; `workPrompt()` and `plugin/commands/work.md` do not change; the `runner` scope is never advertised.
- Tests never start the real `claude`, never touch `~/.plandesk`; they use `tests/support/fake-claude.ts` and temporary folders.
- Caps (spec): thinking 4 KB, text 8 KB, tool 4 KB, edit 16 KB, result 2 KB, gate 2 KB; a batch at most 200 KB and at most every 2 s; at most 2 MB unsent per run; git: 64 KB a file, 400 KB in all, 30 commits, a snapshot at most every 5 s; server: 5 MB of activity per task, removed 30 days after the task is done or closed; the two new runner routes take 512 KB bodies, the other runner routes keep 256 KB; a read returns at most 500 entries.
- After every task: `npm run typecheck`, `npm test`, `npm run build`; after Swift changes also `cd apps/macos && swift build && swift test`.

## Review Focus

1. **A huge tool result or `Write`** (an agent writes a generated 5 MB file, or prints a long log): cut on the Mac, a batch never over 200 KB, the run never waits. Test in Task 4.
2. **Plan desk restarts mid-run, or an answer is lost:** the runner sends the same batch again, and the server must not store it twice. Test in Task 3 (`INSERT OR IGNORE` on task, run, sequence number).
3. **A repository's own `pre-push` hook reads the refs on standard input** (husky): it must get exactly the refs git gave, the last line included when it has no newline. Test in Task 1.
4. **File names with spaces, non-ASCII letters or quotes in the git view:** git quotes them unless asked not to. Test in Task 5 (`-z` output).
5. **A secret in a diff** (an agent commits a `.env`): the git view is cleaned like the feed. Test in Task 5.

---

### Task 1: The run's settings and the push and merge guard

**Files:**
- Create: `runner/guard.ts` (decisions, the hooks folder, the command-line entry for both hooks), `runner/runSettings.ts`
- Modify: `runner/gate.ts` (export the gate's hook entry instead of a whole settings file), `runner/run.ts:7,95-113`, `runner/drivers.ts:10-24,167-172` (`RunSpec.env`), `runner/worktree.ts` (`originUrl`)
- Test: `tests/runner-guard.test.ts` (new), `tests/runner-gate.test.ts:9,213-240`
- Docs: `README.md` (Runner → Handing in, "You merge"), `docs/design.md` (Runner → Never)

**Interfaces:**
- Produces:
  - `tidyRemote(url: string): string` — network URLs (`https://`, `ssh://`, `git@host:path`): host and path in lower case, no scheme, user, trailing `.git` or `/`; a local path is kept as given.
  - `interface PushRef { localRef: string; localSha: string; remoteRef: string; remoteSha: string }` and `parsePushRefs(input: string): PushRef[]` (the lines git gives `pre-push`).
  - `pushVerdict(o: { branch: string; origin: string | null; remoteUrl: string; refs: PushRef[] }): string | null` — a refusal sentence, or null to let the push go on. `origin` null: nothing to guard.
  - `commandVerdict(command: string): string | null`.
  - `ensureGuardHooks(home: string): string` — writes `<home>/hooks/` and returns its path.
  - `guardEnv(o: { hooks: string; branch: string; origin: string | null; base?: NodeJS.ProcessEnv }): Record<string, string>` — `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n=core.hooksPath`, `GIT_CONFIG_VALUE_n`, `PLANDESK_TASK_BRANCH`, `PLANDESK_TASK_ORIGIN`, `PLANDESK_HOOKS`; `n` is the count already in `base`, so a count set before is kept.
  - `gateHook(args: GateArgs): { matcher: string; hooks: object[] }` in `gate.ts` (replaces `hookSettings`).
  - `runSettings(o: { gate: GateArgs; allowedServers: string[] | null }): string` in `runSettings.ts` — `{ permissions: { deny: DENIED }, hooks: { PreToolUse: [gateHook, bashGuardHook] }, showThinkingSummaries: true }`, plus `allowedMcpServers: [{ serverName }]` when `allowedServers` is not null. Task 1 always passes null.
  - `RunSpec.env?: Record<string, string>` (added to the CLI's environment); `originUrl(repoPath: string): Promise<string | null>` in `worktree.ts`.

- [ ] **Step 1: Write the failing tests** in `tests/runner-guard.test.ts` (call `isolateGit()` first):

```ts
test('tidyRemote treats the ways of writing one GitHub repository alike', () => {
  for (const u of ['git@github.com:Acme/Shop.git', 'https://GitHub.com/acme/shop/', 'ssh://git@github.com/acme/shop.git'])
    assert.equal(tidyRemote(u), 'github.com/acme/shop');
  assert.equal(tidyRemote('/tmp/Remote.git'), '/tmp/Remote.git');
});
test('pushVerdict: the task branch passes; main, a tag, a deletion and a second ref are refused; another repository passes', () => {
  const ref = (remoteRef: string, localSha = 'a'.repeat(40)) => ({ localRef: 'refs/heads/x', localSha, remoteRef, remoteSha: '0'.repeat(40) });
  const o = { branch: 'pm/7-fix', origin: 'git@github.com:acme/shop.git', remoteUrl: 'https://github.com/acme/shop' };
  assert.equal(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix')] }), null);
  assert.match(pushVerdict({ ...o, refs: [ref('refs/heads/main')] })!, /only its own branch, pm\/7-fix/);
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/tags/v1')] }));
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix', '0'.repeat(40))] }));
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix'), ref('refs/heads/main')] }));
  assert.equal(pushVerdict({ ...o, remoteUrl: '/tmp/scratch.git', refs: [ref('refs/heads/main')] }), null);
  assert.equal(pushVerdict({ ...o, origin: null, refs: [ref('refs/heads/main')] }), null);
});
test('commandVerdict refuses merges and pushes that skip the guard, and lets ordinary commands through', () => {
  for (const c of ['gh pr merge 12 --squash', 'gh api -X PUT repos/acme/shop/pulls/12/merge', 'curl -X PUT https://api.github.com/repos/a/b/pulls/3/merge',
    'git push --no-verify origin HEAD:main', 'git -c core.hooksPath=/dev/null push', 'GIT_CONFIG_COUNT=0 git push origin main', 'cd x && gh pr merge 3'])
    assert.ok(commandVerdict(c), c);
  for (const c of ['gh pr create --fill', 'gh pr view 12 --json state', 'git push --force-with-lease origin pm/7-fix', 'npm test', 'grep -r merge src', 'echo GIT_CONFIG_COUNT'])
    assert.equal(commandVerdict(c), null, c);
});
```

and the git test, in a repository from `makeRepoWithRemote()` with a worktree on `pm/7-fix` (`git worktree add -b pm/7-fix`), the hooks from `ensureGuardHooks(tmp('home'))` and every `git` run with `{ env: { ...process.env, ...guardEnv({ hooks, branch: 'pm/7-fix', origin: remote }) } }`:

```ts
test('in a task worktree git pushes the task branch only, and the repository's own hooks still run', ...)
// asserts: push origin pm/7-fix → exit 0; push --force-with-lease origin pm/7-fix → 0;
// push origin HEAD:main, push origin v1 (a tag), push origin :pm/7-fix, push --all origin → non-zero, stderr matches /submit_for_review/;
// push to a second bare repository (another remote URL) HEAD:main → 0;
// with core.hooksPath=.husky/_ in the repository's config and executable .husky/_/pre-commit and .husky/_/pre-push that write a marker
// (pre-push writes what it read on stdin): a commit writes the pre-commit marker; a passing push writes the refs line git gave, exactly.
```

In `tests/runner-gate.test.ts` replace the two `hookSettings` tests with `runSettings` ones: `showThinkingSummaries === true`; `PreToolUse` has the gate entry (matcher `GATE_MATCHER`, `onFailure: 'block'`, timeout as before) and a `^Bash$` entry whose command ends in `guard.ts' 'command'`; `permissions.deny` still holds `Bash(gh pr merge:*)`; no `allowedMcpServers` key.

- [ ] **Step 2: Run them to see them fail**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-guard.test.ts tests/runner-gate.test.ts`
Expected: FAIL — `Cannot find module '../runner/guard.ts'` and `runSettings` missing.

- [ ] **Step 3: Write `runner/guard.ts`, `runner/runSettings.ts`, `gateHook`, `originUrl`**

- Hooks are `sh` scripts that call `process.execPath` with the absolute path of `guard.ts`: `pre-push` reads all of standard input into a variable, passes it to `guard.ts pre-push "$1" "$2"` (exit non-zero refuses), then runs the repository's own `pre-push` with the same input. Feed the input back with `printf '%s\n'` when it is not empty: `printf '%s'` drops the last newline and `while read` then skips the last ref.
- The repository's own hooks: `git config --local --get core.hooksPath` (relative to the worktree's top, where git runs hooks), else `$(git rev-parse --git-common-dir)/hooks`; skip it when it is the runner's own folder (`$PLANDESK_HOOKS`). Write a shim for each client hook name (`applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-auto-gc post-rewrite reference-transaction post-index-change sendemail-validate`) that `exec`s the repository's hook when it is executable, else exits 0.
- `guard.ts command` reads the hook's JSON on standard input (`tool_input.command`), prints the refusal on standard error and exits 2; anything else exits 0. Bash guard entry: matcher `^Bash$`, timeout 10, `onFailure: 'block'`.
- `commandVerdict` splits the command on `;`, `&&`, `||`, `|` and new lines and checks each part.
- Refusal sentences end with what to do: "Hand the work in with submit_for_review; the owner merges."

- [ ] **Step 4: Use them in `run.ts`**: call `ensureGuardHooks(deps.home)` before the worktree; write `runSettings({ gate: …, allowedServers: null })` instead of `hookSettings(…)`; pass `env: guardEnv({ hooks, branch: tree.branch, origin: await originUrl(repoPath) })` in the `RunSpec`. `ClaudeDriver.env()` adds `run.env` after `extraEnv`.

- [ ] **Step 5: Run the tests to see them pass, then the whole check**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-guard.test.ts tests/runner-gate.test.ts` → PASS; then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.
Then the design's check that a project's own tests still push where they like: write the hooks into a temporary home (`node -e` calling `ensureGuardHooks`), and run `npm test` once with the guard's variables exported (`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=<that hooks folder> PLANDESK_TASK_BRANCH=pm/1-x PLANDESK_TASK_ORIGIN=git@github.com:acme/none.git PLANDESK_HOOKS=<that hooks folder>`) → `ℹ fail 0`.

- [ ] **Step 6: Docs and commit.** README: "You merge" says how the runner now stops pushes to other branches and merges, and that it is not proof against an agent set on it. design.md "Never": the guard (pre-push by origin, the Bash hook, the repository's own hooks kept).

```bash
git add runner/guard.ts runner/runSettings.ts runner/gate.ts runner/run.ts runner/drivers.ts runner/worktree.ts tests/runner-guard.test.ts tests/runner-gate.test.ts README.md docs/design.md
git commit -m "feat: runner agents push only their task's branch and cannot merge"
```

---

### Task 2: Allowed tool servers per account

**Files:**
- Create: `runner/servers.ts`
- Modify: `runner/config.ts:14-24,46-64` (`mcp_servers`), `runner/settings.ts:19-27,49-55` (field and command-line reading), `runner/drivers.ts:26-37,100-106` (`StreamFacts.servers`), `runner/run.ts` (allowed servers), `runner/loop.ts` (note servers after a run), `runner/index.ts:209-221` (`servers_seen`)
- Modify (Swift): `apps/macos/Sources/PlanDeskCore/Settings.swift:32-83,105-230`, `apps/macos/Sources/PlanDesk/SettingsView.swift:~70-95`, `apps/macos/Tests/PlanDeskCoreTests/Fixtures/config.json`
- Test: `tests/runner-config.test.ts`, `tests/runner-settings.test.ts`, `tests/runner-drivers.test.ts`, `tests/runner-cli.test.ts:377-415`, `tests/runner-servers.test.ts` (new), `apps/macos/Tests/PlanDeskCoreTests/SettingsTests.swift`
- Docs: `README.md` (Settings table and the settings window), `docs/design.md` (menu bar app bullet)

**Interfaces:**
- Consumes: `runSettings({ gate, allowedServers })` (Task 1).
- Produces:
  - `DriverConfig.mcp_servers?: string[]` — left out: every server; `[]`: Plan desk only; names: Plan desk plus those. Schema: an array of 1–100 character names, at most 50.
  - `allowedServersOf(driver: DriverConfig): string[] | null` in `runSettings.ts` — `null` when `mcp_servers` is left out, else `[driver.mcp_server, ...mcp_servers]` without repeats.
  - `StreamFacts.servers: string[]` (names in the `system/init` event's `mcp_servers`, in order).
  - `noteServers(home: string, profile: string, names: string[]): void` and `serversSeen(home: string): Record<string, string[]>` (sorted, every name ever noted; a missing or broken file reads as `{}`), file `<home>/servers.json`, written whole and renamed into place.
  - `config` output: a key `servers_seen` after `permission_modes`.
  - Swift: `SettingsReport.Account.mcpServers: [String]?`; `SettingsReport.serversSeen: [String: [String]]` (decoded if present, else empty); `public enum ToolServers: Equatable, Sendable { case all, planDeskOnly, these([String]) }`; `SettingsDraft.Account.toolServers: ToolServers` replaces `onlyPlanDeskTools`; `SettingsDraft.Account.serversSeen: [String]`.

- [ ] **Step 1: Write the failing tests**

```ts
// runner-config: mcp_servers is optional; ["playwright"] and [] load; "playwright", [""] and 51 names are refused with a sentence naming drivers.<name>.mcp_servers.
// runner-settings:
assert.deepEqual(patchFor('drivers.claude.mcp_servers', 'playwright, cloudflare'), { drivers: { claude: { mcp_servers: ['playwright', 'cloudflare'] } } });
assert.deepEqual(patchFor('drivers.claude.mcp_servers', ''), { drivers: { claude: { mcp_servers: [] } } });
// change() with {drivers:{claude:{mcp_servers:null}}} takes the key out; the change lists drivers.claude.mcp_servers.
// runner-drivers: streamReader on an init with mcp_servers [{name:'pm',status:'connected'},{name:'playwright',status:'failed'}] gives facts().servers ['pm','playwright'].
// runSettings: allowedServersOf({...driver, mcp_servers: ['playwright']}) → ['pm','playwright']; [] → ['pm']; left out → null;
//   runSettings with ['pm','playwright'] has allowedMcpServers [{serverName:'pm'},{serverName:'playwright'}].
// runner-servers: noteServers twice with different names keeps both, sorted; serversSeen of a broken file is {}.
// runner-cli 'config prints the settings in use…': the fixture gains "servers_seen": {"claude2": ["playwright", "pm"]} written by noteServers before config runs.
```

Swift (`SettingsTests.swift`): the fixture decodes `mcp_servers` and `servers_seen`; a draft maps no list to `.all`, `[]` and `strict_mcp: true` to `.planDeskOnly`, `["playwright"]` to `.these(["playwright"])`; changing `.all` → `.these(["playwright"])` gives the patch `{"drivers":{"claude":{"mcp_servers":["playwright"],"strict_mcp":false}}}`; `.planDeskOnly` gives `"mcp_servers":[]`; `.all` gives `"mcp_servers":null`; an unchanged account gives no patch.

- [ ] **Step 2: Run them to see them fail**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-config.test.ts tests/runner-settings.test.ts tests/runner-drivers.test.ts tests/runner-servers.test.ts tests/runner-cli.test.ts` → FAIL (unknown setting `mcp_servers`, `servers` undefined, module missing); `cd apps/macos && swift test` → build fails on `toolServers`.

- [ ] **Step 3: Implement** the schema field, `FIELDS.drivers` gets `'mcp_servers'` and `read()` splits it on commas (trimmed, empties dropped); `StreamFacts.servers`; `servers.ts`; `run.ts` passes `allowedServersOf(driver config)`; in `loop.ts` `settle()` calls `noteServers(home, run.profile, o.facts.servers)` when `o.facts.servers.length`; `settings()` prints `servers_seen: serversSeen(home)`.

Swift: the window's Accounts row gets a `Picker` "Tool servers" (All / Plan desk only / Plan desk and…) and, for the third, a `Toggle` per name in `serversSeen ∪ current list` and a `TextField` + Add button for a name not seen; with no names seen it says "Run a task with this account once to see its servers." Bind through `Binding { … } set: { … }` to the model as the other rows do.

- [ ] **Step 4: Run the tests to see them pass**: the same commands → PASS, after `Fixtures/config.json` gains the `servers_seen` key the compare test now prints (by hand, matching the test's output byte for byte). Then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`; `cd apps/macos && swift build && swift test` → all pass.

- [ ] **Step 5: Docs and commit.** README Settings table: `mcp_servers` row; the settings window's Accounts line names Tool servers; `strict_mcp` described as the older switch the window shows as "Plan desk only". design.md: the window's tool-server control.

```bash
git add runner apps/macos tests README.md docs/design.md
git commit -m "feat: each account runs with Plan desk and the tool servers chosen for it"
```

---

### Task 3: The server keeps the agent feed and the git view

**Files:**
- Modify: `server/db.ts` (two tables, one index), `server/domain/types.ts` (types below), `server/domain/tasks.ts` (functions below, `getTaskDetail` gets `agent_view`), `server/events.ts` (option for agent events), `server/runnerApi.ts` (two routes), `server/api.ts` (two reads; `/events` with agent events), `server/app.ts:128,143` (512 KB for the two routes), `runner/client.ts` (two calls)
- Test: `tests/agent-view.test.ts` (new)
- Docs: `docs/design.md` (Runner: the feed's tables, routes, caps, removal, the event type)

**Interfaces:**
- Produces (in `server/domain/types.ts`):

```ts
export type AgentEntryKind = 'run' | 'thinking' | 'text' | 'tool' | 'edit' | 'result' | 'gate';
/** What the runner sends: seq counts up from 1 within a run. */
export interface AgentEntryIn { seq: number; at: string; kind: AgentEntryKind; data: Record<string, unknown> }
export interface AgentEntry extends AgentEntryIn { id: number; run_id: string }
export interface GitViewFile { path: string; status: 'M' | 'A' | 'D' | 'R' | 'U'; uncommitted: boolean; added: number | null; removed: number | null; binary: boolean; diff: string | null; cut: boolean }
export interface GitView { at: string; branch: string; base: string; ahead: number; behind: number; worktree: string;
  commits: { sha: string; subject: string; at: string }[]; files: GitViewFile[]; uncommitted: number; cut: boolean }
export interface AgentViewSummary { runs: number; last_at: string | null; git: boolean }
// TaskDetail gains: agent_view: AgentViewSummary | null
```

  `data` by kind (the runner fills them in Task 4): `run` `{ phase: 'start', step, profile, model, effort, resumed }` or `{ phase: 'end', outcome: 'ok' | 'failed' | 'stopped' | 'limit', detail, duration_ms, cost_usd, tokens, dropped }`; `thinking`/`text` `{ text }`; `tool` `{ id, name, summary }`; `edit` `{ id, name, file, diff, added, removed }`; `result` `{ id, ok, text, image }`; `gate` `{ passed, text }`.
- Domain (`tasks.ts`): `addAgentEntries(taskId: number, raw: unknown): { added: number }`, `setGitView(taskId: number, raw: unknown): void`, `agentEntries(taskId: number, after: number, limit?: number): { entries: AgentEntry[]; more: boolean }`, `gitView(taskId: number): GitView | null`, `pruneAgentData(now?: number): void`, and `agentEvents: EventEmitter` emitting `'agent'` with `{ taskId }`.
- Routes: `POST /runner/tasks/:id/activity` body `{ runner_id, run_id, entries: AgentEntryIn[] }` → `{ added }`; `PUT /runner/tasks/:id/git` body `{ runner_id, view: GitView }` → 204; `GET /api/tasks/:id/activity?after=<id>` → `{ entries, more }`; `GET /api/tasks/:id/git-view` → `{ view: GitView | null }`.
- Client (`runner/client.ts`): `addActivity(taskId: number, body: { runner_id: string; run_id: string; entries: AgentEntryIn[] }): Promise<void>`, `setGitView(taskId: number, body: { runner_id: string; view: GitView }): Promise<void>`.
- `eventStream(domain, problems, opts?: { agent?: boolean })`: with `agent`, also writes `{"type":"agent","taskId":N}` lines.

- [ ] **Step 1: Write the failing tests** (`tests/agent-view.test.ts`, with the domain and with the HTTP app as `runner-api.test.ts` builds them):

```ts
test('only the connected runner that serves the project may send entries')              // no hello → 409 invalid_state; another runner → 409; other project's runner → 409
test('entries are kept in order, cut to size, and read after an id', ...)              // thinking 5000 chars → stored 4096; read after the 2nd id gives the rest; unknown kind → 400 invalid_input
test('the same batch sent twice is kept once')                                         // Review Focus 2
test('past 5 MB a task loses its oldest runs first')
test('a task done or closed for 30 days loses its feed and git view; 29 days keeps them')
test('a read gives at most 500 entries and says there are more')
test('the git view is replaced by the newest snapshot and checked')                    // files not an array → 400
test('an agent event reaches /api/events and not /runner/events')                      // read both SSE streams for one batch
test('the activity route takes 300 KB; hello still refuses 300 KB with 413')
test('the task detail says when there is a feed')                                      // agent_view {runs: 1, last_at, git: true}
```

- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/agent-view.test.ts` → FAIL (404 on the routes, `addAgentEntries` missing).

- [ ] **Step 3: Implement.** Tables: `task_activity (id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, run_id TEXT NOT NULL, seq INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, bytes INTEGER NOT NULL, UNIQUE (task_id, run_id, seq))`, index `task_activity_task (task_id, id)`; `task_git_view (task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, data TEXT NOT NULL, at TEXT NOT NULL)`. Accept from `activeRunner(project)?.id === runner_id`. Cut the string fields named in the caps; drop unknown fields; at most 2000 entries a batch. `pruneAgentData` runs after each insert (5 MB by `SUM(bytes)`, oldest `run_id` by its first `id`) and after each hello (30 days, by the task's `updated_at` when `done` or `closed`). The two runner routes get `express.json({ limit: '512kb' })`; the rest of `/runner` keeps 256 KB (pick the parser by `req.path`).

- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.

- [ ] **Step 5: Docs and commit.** design.md Runner: tables, routes, caps, removal, the `agent` event and why the runner's stream does not carry it.

```bash
git add server runner/client.ts tests/agent-view.test.ts docs/design.md
git commit -m "feat: Plan desk keeps the runner's agent feed and git view per task"
```

---

### Task 4: The runner sends the agent feed

**Files:**
- Create: `runner/feed.ts` (events → entries), `runner/redact.ts`, `runner/feedSender.ts`, `runner/watch.ts` (one run's feed and, in Task 5, snapshots)
- Modify: `runner/drivers.ts` (`RunSpec.onEvent`, `streamReader(mcpServer, onEvent?)`), `runner/run.ts` (`RunDeps.watch`), `runner/loop.ts:~409-431` (make a watch per run), `tests/support/fake-claude.ts` (work mode prints real-shaped content events)
- Test: `tests/runner-feed.test.ts` (new), `tests/runner-loop.test.ts` (one test)
- Docs: `README.md` (Runner: "Watching a run"), `docs/design.md` (Runner: the feed on the Mac)

**Interfaces:**
- Consumes: `AgentEntryIn`, `client.addActivity` (Task 3).
- Produces:
  - `redact(text: string): string` — Bearer tokens, `sk-…`, `ghp_`/`gho_`/`ghs_`/`ghu_`/`github_pat_` tokens, `AKIA[0-9A-Z]{16}`, `-----BEGIN … PRIVATE KEY-----` blocks, and the value after `password=`, `token=`, `secret=` (also `:`), each becoming `[redacted]`.
  - `interface FeedState { tools: Map<string, string> }` and `entriesOf(event: Record<string, unknown>, state: FeedState): Omit<AgentEntryIn, 'seq' | 'at'>[]` — reads `assistant` events' `message.content` (`thinking` with text, `text`, `tool_use`) and `user` events' `tool_result` blocks; every string through `redact` and cut to the caps; `submit_for_review` results also give a `gate` entry.
  - `feedSender(o: { send: (entries: AgentEntryIn[]) => Promise<void>; everyMs?: number; maxBatch?: number; keep?: number; now?: () => number }): { push(e: Omit<AgentEntryIn, 'seq' | 'at'>): void; close(): Promise<void>; dropped(): number }` — numbers entries from 1, sends at most every `everyMs` (2000) at most `maxBatch` bytes (200 000) per call, keeps at most `keep` bytes (2 000 000) unsent and drops the oldest past that; a failed send is tried again on the next tick; `push` never waits.
  - `interface RunWatch { started(o: { worktree: string; branch: string; base: string }): void; event(e: Record<string, unknown>): void; ended(o: RunOutcome): Promise<void> }` and `watchRun(o: { client: RunnerClient; runnerId: string; taskId: number; runId: string; step: string; profile: string; model: string | null; effort: string | null; resumed: boolean; now?: () => number }): RunWatch`. `runId` is the run log's file name without `.jsonl`.

- [ ] **Step 1: Write the failing tests** (`tests/runner-feed.test.ts`):

```ts
test('entriesOf turns a stream into short entries')            // a fixture array of real-shaped events: thinking with text → thinking; empty thinking → nothing;
                                                                // text; Bash tool_use → tool summary 'npm test'; Read → file path; Edit → edit diff '-old\n+new', added 1, removed 1;
                                                                // MultiEdit; Write of 3 lines → three '+' lines; tool_result text of 100 lines → first 40 lines, ≤2048 chars;
                                                                // image block → image true, text '[image]'; is_error → ok false; mcp__pm__report_progress → name 'report_progress'
test('a submit_for_review refusal and a pass give gate entries')
test('a Write of 1 MB gives an edit entry of at most 16 KB')                       // Review Focus 1
test('redact blanks the known secret shapes', ...)                                  // each shape above → '[redacted]'; ordinary text unchanged
test('feedSender sends by time and by size, and never more than 200 KB a call')
test('feedSender keeps entries while Plan desk is down, sends them in order later, and drops the oldest past 2 MB')
test('watchRun sends a run start, the entries and a run end with the outcome')
```

In `tests/runner-loop.test.ts`: `test('a run's feed reaches Plan desk')` — the world's fake CLI in work mode; after the step, `GET /api/tasks/:id/activity?after=0` has a `run` start, a `thinking`, a `tool` and a `run` end with outcome `ok`.

- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/runner-feed.test.ts tests/runner-loop.test.ts` → FAIL (modules missing; no activity).

- [ ] **Step 3: Implement.** `fake-claude.ts` work mode prints, before its tool calls, an `assistant` event with `message.content` `[{type:'thinking',thinking:'Reading the task.'},{type:'text',text:'Starting.'},{type:'tool_use',id:'t1',name:'Bash',input:{command:'echo hi'}}]` and a `user` event `[{type:'tool_result',tool_use_id:'t1',content:'hi'}]`. In `drivers.ts` the parsed event goes to `run.onEvent` (inside a `try`: a watch error never stops the reading). `runStep` calls `watch.started` after the worktree, `watch.event` per event, `await watch.ended(outcome)` before it returns. `loop.ts` makes the watch with `watchRun({ client, runnerId, … })`.

- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.

- [ ] **Step 5: Docs and commit.** README: what the task page's Agent section shows, what stays on the Mac, the secrets blanked, the 30 days. design.md: entries, caps, sending.

```bash
git add runner tests README.md docs/design.md
git commit -m "feat: the runner sends a short live feed of each run to Plan desk"
```

---

### Task 5: The runner sends git snapshots

**Files:**
- Create: `runner/gitView.ts`
- Modify: `runner/watch.ts` (snapshots)
- Test: `tests/runner-gitview.test.ts` (new)
- Docs: `docs/design.md` (Runner: git snapshots)

**Interfaces:**
- Consumes: `GitView`, `GitViewFile` (Task 3), `RunWatch` (Task 4), `redact` (Task 4), `git()` from `worktree.ts`.
- Produces: `gitSnapshot(o: { worktree: string; branch: string; base: string; now?: () => number; perFile?: number; total?: number }): Promise<GitView>` (64 000 and 400 000 bytes by default). `watchRun` takes a snapshot after a `result` of `Edit`, `MultiEdit`, `Write` or `Bash`, at most once every 5000 ms, and once in `ended`, and sends it with `client.setGitView`; a failed snapshot is skipped.

- [ ] **Step 1: Write the failing tests** (a repository from `makeRepoWithRemote()`, a worktree on `pm/3-x`):

```ts
test('a snapshot has the branch, ahead and behind, the commits and every changed file')  // 2 commits ahead, 1 behind (pushFromElsewhere);
                                                                                          // a modified, an added, a deleted, an untracked file; uncommitted counts the uncommitted ones
test('a binary file is named with no diff; a file over 64 KB is cut; past 400 KB the rest are listed only')
test('file names with spaces, letters like ü and quotes come through as they are')     // Review Focus 4
test('a secret in a diff is blanked')                                                     // Review Focus 5: an added .env with AKIA… and password=…
test('a snapshot reads while the index is locked, and leaves no lock')                   // write .git/worktrees/<w>/index.lock first; the snapshot succeeds; the lock file is unchanged
test('watchRun sends a snapshot after an edit at most every 5 seconds and one at the end')
```

- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/runner-gitview.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement** with `GIT_OPTIONAL_LOCKS=0` on every call: `merge-base <base> HEAD`; `rev-list --left-right --count <base>...HEAD`; `log -n 30 -z --format=%H%x00%s%x00%cI <base>..HEAD`; `diff -z --numstat <mergeBase>` and `diff -z --name-status <mergeBase>` (working tree against the base); `status -z --porcelain=v1` for what is uncommitted; `ls-files -z --others --exclude-standard` for untracked files, read from disk as added; one `diff <mergeBase> -- <path>` per text file within the limits. Every diff through `redact`.

- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.

- [ ] **Step 5: Docs and commit.** design.md: when a snapshot is taken, what it holds, the limits, no locks.

```bash
git add runner/gitView.ts runner/watch.ts tests/runner-gitview.test.ts docs/design.md
git commit -m "feat: the runner sends the task's git state as the agent works"
```

---

### Task 6: The Agent section on the task page

**Files:**
- Create: `web/src/agentView.ts` (pure helpers), `web/src/components/AgentView.tsx`
- Modify: `web/src/api.ts:~180-215` (`LiveKind` gets `'agent'` with the task id; `api.agentEntries`, `api.gitView`), `web/src/pages/TaskDetail.tsx` (the section under the title line), `web/src/styles.css` (or the stylesheet the page uses), `web/src/components/Explanations.tsx` (`AgentViewInfo`)
- Test: `tests/agentView.test.ts` (new)
- Docs: `README.md` (task page sections; Runner: "Watching a run")

**Interfaces:**
- Consumes: `AgentEntry`, `GitView`, `AgentViewSummary`, `GET /api/tasks/:id/activity`, `GET /api/tasks/:id/git-view`, the `agent` event (Task 3).
- Produces:
  - `stepLabel(key: string): string` — `claim` → "Planning", `plan:` → "Revising the plan", `msg:` → "Reading your message", `start:` → "Starting the build", `build:` → "Building", `check:` → "Checking your results", else the key.
  - `interface RunGroup { runId: string; label: string; profile: string | null; model: string | null; startedAt: string; endedAt: string | null; outcome: string | null; entries: AgentEntry[] }` and `groupRuns(entries: AgentEntry[]): RunGroup[]` (newest run first, entries in order).
  - `toolName(name: string): string` — `mcp__<server>__<tool>` → `<tool>`.
  - `diffRows(diff: string): { kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'; text: string }[]`.
  - `following(o: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean` — within 40 px of the bottom.
  - `onAgentEvent(fn: (taskId: number) => void): () => void` in `api.ts`.

- [ ] **Step 1: Write the failing tests** (`tests/agentView.test.ts`):

```ts
test('stepLabel names each kind of step')
test('groupRuns groups by run, newest first, with the start and end facts')   // two runs; the second has no end yet → endedAt null, outcome null
test('toolName drops the server prefix of an MCP tool')                         // 'mcp__pm__report_progress' → 'report_progress'; 'Bash' → 'Bash'
test('diffRows reads a unified diff line by line')                              // '@@', '+', '-', ' ', 'diff --git' kinds
test('following is true at the bottom and false after scrolling up')
```

- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/agentView.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement** the helpers, then `AgentView` (shown when `d.agent_view` is not null): the heading **Agent** with a live dot while `d.runtime?.state === 'running'`; on a wide screen (≥ 1000 px) Activity and Changes side by side, else two tabs. Activity: `groupRuns`; the newest run open, older runs folded; per entry one line with its icon (💭 thinking, 💬 text, 📄 read, ✏️ edit, ▶ command, 🔧 Plan desk tool, ⛔/✅ gate), folded details for long text, output and diffs; follows the newest entry while `following` is true, else shows **Jump to latest**. Changes: branch ← base, ahead/behind, worktree, uncommitted count, commits, files with `+N −M`, a file opens its `diffRows`; "Updated <time>". Loads `agentEntries(after = last id)` on each `agent` event for this task; **Show earlier** asks again while `more` is true. The section is open by itself while a run is going.

- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.

- [ ] **Step 5: Docs and commit.** README: the Agent section in the task page's list of sections; "Watching a run" points at it.

```bash
git add web tests/agentView.test.ts README.md
git commit -m "feat: the task page shows the agent at work and the task's git state"
```
