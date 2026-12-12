# Runner Settings in the Menu Bar App: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner changes the runner's settings in a **Settings…** window of the menu bar app, and the same changes work from a terminal.

**Architecture:**
- **Runner (`runner/`):** three commands, `config`, `set` and `remove`. What a change may touch is decided in one new file of pure functions, `runner/settings.ts`; the schema and its sentences stay in `runner/config.ts`. (The spec says "the rules in `runner/config.ts`": the schema is the rules it means, and it leaves the function names to the builder.)
- **App core (`apps/macos/Sources/PlanDeskCore`):** reads what `config` prints, holds the form's draft, and makes the patch for `set --json`. Plain values, tested without a window.
- **App (`apps/macos/Sources/PlanDesk`):** one AppKit window that hosts a SwiftUI form. AppKit, because the question at closing with unsaved changes needs `windowShouldClose`.

**Tech Stack:** Node 24 (TypeScript, type stripping), zod 4, `node:test`; Swift 6.2, SwiftUI and AppKit, Swift Testing.

**Spec:** `docs/superpowers/specs/2026-12-12-app-settings-design.md`

**Where the work happens:** a git worktree on a branch of its own that starts at `feat/app-settings` (which has the spec and this plan), with `npm ci` run in it first. The main checkout is what the owner's live runner is started from: change no file there. One commit per task, each ending with the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Global Constraints

- **Nothing is pushed or merged until the owner says so.** A push to `main` deploys.
- **No new dependency** in `package.json`; the Swift package keeps having none.
- **`bypassPermissions` is never a default**, the window never offers it, and `set` refuses to choose it. The default `permission_mode` is `auto`.
- **The app never talks to Plan desk.** It reads `status.json` and runs the runner's commands.
- **The app builds with the command line tools alone:** no `@State` (see `PlanDeskApp.swift`). Bind with `Binding { … } set: { … }` to an `@Observable` model.
- **A scratch home only.** Tests and every hand check use a temporary `PLANDESK_HOME`, never `~/.plandesk`. No test starts the real `claude`.
- **The owner's runner and their PlanDesk.app are theirs:** never stop or restart them, never run `install` or `uninstall`. Stop only the programs this work started, by process id.
- **Values:** top-level settings `server`, `max_active_tasks`, `default_profile`, `paused`, `run_timeout_minutes`; account fields `command`, `config_dir`, `permission_mode`, `mcp_server`, `strict_mcp`; repository fields `test_command`, `deliver` (`pr`, `branch`); the window offers 1 to 8 tasks at once (the runner takes 1 to 64); a run lasts 1 to 1440 minutes.
- **Sentences** a person reads are whole sentences in the runner's plain style, and say what was not done as well as what was.
- After every task: `npm run typecheck`, `npm test`, `npm run build`; after a Swift task also `cd apps/macos && swift build && swift test`.

## Review Focus

1. **A project name with a dot, a space or a quote** (`my.shop`). The path form reaches it (`repos.my.shop.test_command`), the window's patch reaches it, and no other repository changes. Tested in Task 1 (`a name with a dot…`) and Task 3 (`a name with a dot or a quote…`).
2. **The settings change elsewhere while the window is open** (the menu's Pause, an `add` in a terminal). Save sends only what the owner changed, and the other change stays. Tested in Task 2 (`set --json … keeps what it does not name`) and Task 3 (`saving sends only what was changed`).
3. **Node prints a line besides the JSON** (a warning; the app reads both streams as one). The window still reads the settings. Tested in Task 3 (`a line that is not part of the settings…`).
4. **A status file left by a runner that died mid-step** lists a running task for ever. `remove` is not refused by it. Tested in Tasks 1 and 2 (stale status).
5. **A value that only looks different** (an address with a trailing slash or spaces around it, a test command of spaces only). Nothing is written, and Save does not ask about stopping agents. Tested in Task 1 (`what already is so…`) and Task 3 (`what only looks different…`).

---

### Task 1: What a change may touch

**Files:**
- Create: `runner/settings.ts`, `tests/runner-settings.test.ts`
- Modify: `runner/config.ts` (`parse`, near line 104), `tests/runner-config.test.ts`

**Interfaces:**
- Consumes: `defaultConfig()`, `RunnerConfig`, `PERMISSION_MODES` (`runner/config.ts`); `isFresh`, `RunnerStatus` (`runner/status.ts`).
- Produces:

```ts
// runner/config.ts
/** The config an object gives, with a default for everything it leaves out. Throws an Error
 *  whose message names the wrong keys and has no file path in front. */
export function checkConfig(value: unknown): RunnerConfig;

// runner/settings.ts
export type Patch = Record<string, unknown>; // a JSON merge patch (RFC 7386)
export interface Change { key: string; value: unknown } // value undefined: the key was taken out
/** The patch that sets one key as the command line gives it. `value` null: back to the default. */
export function patchFor(key: string, value: string | null): Patch;
/** `config` with `patch` laid onto it and checked; `changed` has each setting whose value now
 *  differs, in the patch's order. Throws an Error with a sentence for the person. `file` is the
 *  config file's path, for the sentences that name it. `config` itself is not changed. */
export function change(config: RunnerConfig, patch: unknown, file: string): { config: RunnerConfig; changed: Change[] };
/** `config` without the repository. Throws for an unknown name, and when `status` is fresh at
 *  `now` and lists a running step of that project. */
export function withoutRepo(config: RunnerConfig, project: string, status: RunnerStatus | null, now: number): RunnerConfig;
```

- [ ] **Step 1: Write the failing tests**

In `tests/runner-config.test.ts`, test `an object is checked with the same rules, and the sentence has no file in front`:

```ts
assert.equal(checkConfig({}).drivers.claude2.config_dir, '~/.claude-2');
assert.throws(() => checkConfig({ max_active_tasks: 'many' }), { message: 'max_active_tasks must be a whole number from 1 to 64.' });
assert.throws(() => checkConfig({ drivers: { manual: {} } }), /^drivers\.manual cannot be a driver/);
```

`tests/runner-settings.test.ts` starts with:

```ts
const FILE = '/Users/me/.plandesk/config.json';
const base = (): RunnerConfig => ({ ...defaultConfig(), repos: { shop: { path: '/code/shop', test_command: 'npm test' }, 'my.shop': { path: '/code/my.shop', deliver: 'branch' } } });
const set = (key: string, value: string | null, config = base()) => change(config, patchFor(key, value), FILE);
const keys = (r: { changed: Change[] }) => r.changed.map((c) => c.key);
const bypassed = () => { const c = base(); c.drivers.claude.permission_mode = 'bypassPermissions'; return c; };
const status = (project: string, updated_at: string) => ({ version: 1, updated_at, running: [{ task_id: 12, project }] }) as unknown as RunnerStatus;
const NOW = Date.parse('2026-12-12T10:00:00Z');
```

and holds these tests:

| Test | Assertions |
|---|---|
| `one key: a number, a boolean and text are read by the kind of the setting` | `set('max_active_tasks','4')` gives `config.max_active_tasks === 4` and `changed` deep-equal `[{ key: 'max_active_tasks', value: 4 }]`; `set('paused','true').config.paused === true`; `set('drivers.claude2.strict_mcp','true').config.drivers.claude2.strict_mcp === true`; `set('repos.shop.test_command','true').config.repos.shop.test_command === 'true'`; `set('default_profile','claude2').config.default_profile === 'claude2'` |
| `a name with a dot is everything between the group and the field` | `set('repos.my.shop.test_command','make check')`: `config.repos['my.shop'].test_command === 'make check'`, `config.repos.shop` deep-equal `base().repos.shop`, `keys` is `['repos.my.shop.test_command']` |
| `back to the default` | with `max_active_tasks: 7`, `set('max_active_tasks', null, c).config.max_active_tasks === 2`; `set('repos.shop.test_command', null)`: `'test_command' in config.repos.shop === false`, `changed` deep-equal `[{ key: 'repos.shop.test_command', value: undefined }]`; `set('repos.my.shop.deliver', null)`: no `deliver` key; with `drivers.claude2.config_dir = '/elsewhere'`, `set('drivers.claude2.config_dir', null, c).config.drivers.claude2.config_dir === '~/.claude-2'`; with a third account `work` (`config_dir: '~/.claude-work'`, `permission_mode: 'plan'`): `drivers.work.config_dir` back to default has no `config_dir` key, `drivers.work.permission_mode` back to default is `'auto'` |
| `a change is laid onto the loaded config: an account keeps what the patch does not name` | `change(defaultConfig(), { drivers: { claude2: { permission_mode: 'plan' } } }, FILE).config.drivers.claude2` deep-equal `{ command: 'claude', config_dir: '~/.claude-2', permission_mode: 'plan', mcp_server: 'pm', strict_mcp: false }` |
| `several settings in one patch, in the order given` | patch `{ server: 'https://desk.example/', repos: { shop: { deliver: 'pr', test_command: null } } }`: `config.server === 'https://desk.example'`, `keys` is `['server','repos.shop.deliver','repos.shop.test_command']` |
| `what already is so is not a change` | `changed` is `[]` for `set('max_active_tasks','2')`, for `set('server',' http://127.0.0.1:4317/ ')` and for `change(base(), {}, FILE)` |
| `a key that is not a setting is refused, with the settings there are` | each of `set('max_tasks','3')`, `set('repos.shop','x')`, `set('drivers.claude.model','opus')`, `set('repos.shop.branch','x')`, `change(base(), { repos: { shop: { branch: 'x' } } }, FILE)` throws `/is not a setting\. The settings are: server, max_active_tasks, default_profile, paused, run_timeout_minutes, drivers\.<name>\.<field>/`, and the message starts with the key given |
| `an unknown account or repository is refused, with the names there are` | `set('drivers.cluade2.permission_mode','plan')` throws `/No account named "cluade2" is in the config\. There are: claude, claude2\./`; `set('repos.shp.deliver','pr')` throws `/No repository named "shp" is in the config\. There are: shop, my\.shop\./`; on `defaultConfig()` it throws `/No repository named "shp" is in the config\. There are none/` |
| `set makes no account and no repository, and takes none out` | each of the patches `{ repos: { shop: null } }`, `{ repos: null }`, `{ drivers: null }`, `{ drivers: { claude2: null } }`, `{ repos: { shop: 'x' } }`, `{ drivers: [] }` throws `/set takes no account and no repository out, and makes none/`; `set('repos.shop.path','/elsewhere')` throws `/repos\.shop\.path is not changed by set: remove the repository and add it again/` |
| `bypassPermissions is not chosen by set; an account that has it keeps it, and set can take it away` | `set('drivers.claude.permission_mode','bypassPermissions')` throws `/bypassPermissions is chosen only by hand/` and the message includes `FILE`; so does the patch `{ drivers: { claude2: { permission_mode: 'bypassPermissions' } } }` on `bypassed()`; `set('max_active_tasks','3', bypassed()).config.drivers.claude.permission_mode === 'bypassPermissions'`; `keys(change(bypassed(), { drivers: { claude: { permission_mode: 'bypassPermissions', strict_mcp: true } } }, FILE))` is `['drivers.claude.strict_mcp']`; `set('drivers.claude.permission_mode','auto', bypassed()).config.drivers.claude.permission_mode === 'auto'` |
| `a wrong value is refused with the sentence that names the key` | `set('run_timeout_minutes','0')` throws exactly `{ message: 'run_timeout_minutes must be a whole number of minutes from 1 to 1440.' }`; and by pattern: `set('max_active_tasks','many')` `/max_active_tasks must be a whole number from 1 to 64\./`, `set('server','desk.example')` `/server must be the address of Plan desk, starting with http:\/\/ or https:\/\//`, `set('default_profile','claude3')` `/default_profile must name one of the drivers \(claude, claude2\)/`, `set('repos.shop.deliver','merge')` `/repos\.shop\.deliver must be pr or branch\./`, `set('paused','yes')` `/paused must be true or false\./`, `set('repos.shop.test_command','   ')` `/repos\.shop\.test_command must be a command, or left out\./`; `change(base(), x, FILE)` for `x` of `'paused'`, `[]`, `null` throws `/A change is one JSON object of settings/` |
| `the config given is not changed, and keys the runner does not know stay` | with `c = { ...base(), note: 'mine' }` and `before = structuredClone(c)`: after `out = set('paused','true', c)`, `c` deep-equals `before` and `(out.config as any).note === 'mine'` |
| `a repository is taken out, but not one a step runs in` | `Object.keys(withoutRepo(base(), 'shop', null, NOW).repos)` is `['my.shop']`, and `base()` given is unchanged; `withoutRepo(base(), 'shp', null, NOW)` throws `/No repository named "shp" is in the config\. There are: shop, my\.shop\./`; with `status('shop', '2026-12-12T09:59:50Z')` it throws `/Task #12 of "shop" is running a step now\. Remove the repository when the step is over/`; with `status('shop', '2026-12-12T09:58:00Z')` (stale) and with `status('my.shop', '2026-12-12T09:59:50Z')` (another project) `shop` is removed |

- [ ] **Step 2: Run them and see them fail**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-settings.test.ts tests/runner-config.test.ts`
Expected: FAIL. `runner/settings.ts` is not there, and `checkConfig` is not exported.

- [ ] **Step 3: Implement `checkConfig` in `runner/config.ts`**

Move what `parse` does after `JSON.parse` into `checkConfig`, with the messages as they are minus the `${file}: ` in front; `parse` adds it back, so every existing message stays byte for byte.

- [ ] **Step 4: Implement `runner/settings.ts`**

`patchFor`: a key with no `.` is a top-level key; after `drivers.` or `repos.` the field is what follows the last `.` and the name is everything between; any other shape throws the "is not a setting" sentence. The text of `max_active_tasks` and `run_timeout_minutes` becomes a number when it matches `/^-?\d+$/`, and that of `paused` and `strict_mcp` a boolean when it is `true` or `false`; other text is passed on as it is, so the schema's own sentence answers.

`change`, in this order:
1. Refuse what is not one JSON object.
2. Walk the patch against the keys of Global Constraints and the names in `config`, refusing as the tests say (the "takes none out, and makes none" sentence ends with: `A repository comes with "add <path>" and goes with "remove <project>"; an account is written in the config file by hand.`).
3. On a deep copy, lay each leaf. `null` means the value `defaultConfig()` has at that key (for `claude` and `claude2`, their own ready values); where it has none, delete the key and let the schema's default fill it.
4. Refuse a `permission_mode` that is now `bypassPermissions` and was not before: `` `bypassPermissions is chosen only by hand: write it as the permission_mode of "${name}" in ${file}. set does not choose it.` ``
5. `checkConfig(copy)`.
6. `changed`: the patch's leaves whose value in the checked config differs from `config` (`isDeepStrictEqual`).

`withoutRepo` ends its refusal with: `Remove the repository when the step is over; pause the runner first if it should start no other step of it.`

- [ ] **Step 5: Run the tests and see them pass**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-settings.test.ts tests/runner-config.test.ts`
Expected: PASS, every test.

- [ ] **Step 6: The whole check, then commit**

Run: `npm run typecheck && npm test && npm run build`. Expected: exit 0, no failing test.

```bash
git add runner/settings.ts runner/config.ts tests/runner-settings.test.ts tests/runner-config.test.ts
git commit -m "feat: what a change to the runner's settings may touch"
```

---

### Task 2: The commands `config`, `set` and `remove`

**Files:**
- Modify: `runner/index.ts` (`USAGE`, three functions beside `add`, `main`), `tests/runner-cli.test.ts`, `README.md` (Runner → Settings, and the `runner/` line under Development), `docs/design.md` (Runner)
- Create: `apps/macos/Tests/PlanDeskCoreTests/Fixtures/config.json`

**Interfaces:**
- Consumes: `patchFor`, `change`, `withoutRepo` (Task 1); `loadConfig`, `saveConfig`, `configPath`, `expandHome`, `PERMISSION_MODES`; `deliveryOf`; `readStatus`.
- Produces: the commands, and the fixture Task 3 decodes. What they print:

| Command | stdout, exit 0 |
|---|---|
| `config` | `JSON.stringify({ file, config, remote_delivers, permission_modes }, null, 2)`: `file` is `configPath(home)`, `config` is `loadConfig(home)`, `remote_delivers` has for every repository `deliveryOf(expandHome(path))`, or `'branch'` when that throws, `permission_modes` is `PERMISSION_MODES`. It writes nothing |
| `set <key> <value>`, `set <key> --default`, `set --json <patch>` | one line per change, `` `Set ${key}: ${JSON.stringify(value)}` `` or `` `Took out ${key}.` ``; then `A runner that is running picks it up in a few seconds.`, or when `server` changed `A runner that is running stops what it runs and starts over with the new Plan desk.` With no change: `Nothing changed: the config already says that.`, and nothing is written |
| `remove <project>` | `` `Removed "${name}" from the config.` ``, `The runner starts nothing more for it.`, `` `Its folder (${path}), its branches and its worktrees under ${join(home, 'worktrees')} are left as they are.` ``, `A runner that is running picks it up in a few seconds.` |

Any other count of arguments is `WrongUse`. A `--json` text that does not parse fails with `` `The patch is not valid JSON: ${message}` ``. Every failure is exit 1 with the sentence on stderr, as `main` already does.

`USAGE` gains, in this order after `add <path>`:

```
  remove <project> Stop serving a repository. Its folder, its branches and its worktrees stay.
  config           The settings in use, as JSON: what the config file says, and the default for the rest.
  set <key> <value>  Change a setting. "set <key> --default" puts it back; "set --json <patch>" changes several at once.
```

- [ ] **Step 1: Write the failing tests** in `tests/runner-cli.test.ts`, each through `run(home, …)`

The home for the `config` test is written with `writeFileSync`, where `shop` is `makeRepo()` with `sh(shop, 'git', 'remote', 'add', 'origin', 'https://github.com/acme/shop.git')` and `notes` is `makeRepo()`:

```ts
{ server: 'https://desk.example', max_active_tasks: 3, default_profile: 'claude2', run_timeout_minutes: 90,
  drivers: { claude2: { config_dir: '~/.claude-2', permission_mode: 'plan', strict_mcp: true } },
  repos: { shop: { path: shop, test_command: 'npm test', deliver: 'branch' }, notes: { path: notes }, gone: { path: join(home, 'no-such-folder') } } }
```

| Test | Assertions |
|---|---|
| `config prints the settings in use, for a person and for the app` | exit 0; `JSON.parse(out)`: `file === join(home, 'config.json')`, `config.drivers.claude.permission_mode === 'auto'`, `config.paused === false`, `remote_delivers` deep-equal `{ shop: 'pr', notes: 'branch', gone: 'branch' }`, `permission_modes` deep-equal the six modes; and `out.replaceAll(shop, '/Users/me/code/shop').replaceAll(notes, '/Users/me/code/notes').replaceAll(home, '/Users/me/.plandesk')` equals the fixture file's text. With no config file: exit 0, `config.server === 'http://127.0.0.1:4317'`, and `existsSync(join(home, 'config.json')) === false`. With `{ "max_active_tasks": "many" }`: exit 1, stderr `/max_active_tasks must be a whole number from 1 to 64/`, `out === ''` |
| `set changes one setting, says what it changed, and writes nothing when nothing changes` | `set default_profile claude2`: exit 0, out `/^Set default_profile: "claude2"$/m` and `/A runner that is running picks it up in a few seconds\./`, `loadConfig(home).default_profile === 'claude2'`; the same again: out `/Nothing changed: the config already says that\./` and `statSync(file).ino` as before; `set repos.shop.test_command "npm test"` then `set repos.shop.test_command --default`: out `/^Took out repos\.shop\.test_command\.$/m` and no `test_command` key; `set server https://desk.example`: out `/stops what it runs and starts over with the new Plan desk/`; each of `set`, `set paused`, `set a b c`, `set --json`: exit 1, stderr `/Usage:/` |
| `set --json changes several settings in one write, and keeps what it does not name` | file `{ "server": "http://127.0.0.1:1", "note": "mine", "repos": { "shop": { "path": … } } }`; `set --json '{"drivers":{"claude2":{"permission_mode":"plan"}},"max_active_tasks":3}'`: `loadConfig(home).drivers.claude2` has `config_dir: '~/.claude-2'` and `permission_mode: 'plan'`, `max_active_tasks === 3`, and the file's own JSON still has `note === 'mine'`. Then `paused` is set to `true` in the file by hand, and `set --json '{"run_timeout_minutes":90}'` leaves `loadConfig(home).paused === true` |
| `set refuses what it may not do, and leaves the file as it was` | for each row exit 1, the pattern on stderr, and the file's bytes as before: `run_timeout_minutes 0` `/^run_timeout_minutes must be a whole number of minutes from 1 to 1440\.$/m`; `max_tasks 3` `/max_tasks is not a setting/`; `drivers.cluade2.permission_mode plan` `/No account named "cluade2"/`; `drivers.claude.permission_mode bypassPermissions` `/bypassPermissions is chosen only by hand/` with `join(home, 'config.json')` in it; `--json {"repos":{"shop":null}}` `/takes no account and no repository out/`; `--json {"paused":` `/The patch is not valid JSON/`. And with the file `{ "max_active_tasks": "many" }`, `set paused true` is exit 1 and the file stays byte for byte |
| `remove takes a repository out of the config and leaves everything of it on the disk` | `remove shop`: exit 0, out `/^Removed "shop" from the config\.$/m` and `/its branches and its worktrees under .* are left as they are/`, no `shop` in `loadConfig(home).repos`, `existsSync(shop)`; `remove shp`: exit 1, stderr `/No repository named "shp" is in the config/`; with `writeStatus` of a status that is fresh and has a running task 12 of `shop`: exit 1, stderr `/Task #12 of "shop" is running a step now/`, `shop` still in the config; the same status with `updated_at` two minutes ago: exit 0; `remove` and `remove a b`: exit 1, stderr `/Usage:/` |
| `help lists every command` (existing) | add `'remove <project>'`, `'config'`, `'set <key> <value>'` to its list |

- [ ] **Step 2: Run them and see them fail**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-cli.test.ts`
Expected: the new tests FAIL with the usage text on stderr (the commands are unknown); the others pass.

- [ ] **Step 3: Implement the three commands and `USAGE` in `runner/index.ts`**

Each loads with `loadConfig(home)` first, so a file that does not load ends the command before anything is written. `set` writes with `saveConfig` only when `changed` is not empty.

- [ ] **Step 4: Write the fixture**

Write `apps/macos/Tests/PlanDeskCoreTests/Fixtures/config.json` as the `config` test's output with the three paths replaced as in the test. Read it: `server` is `https://desk.example`, `drivers` has `claude` then `claude2`, `repos.shop.deliver` is `branch` while `remote_delivers.shop` is `pr`.

- [ ] **Step 5: Run the tests and see them pass**

Run: `node --disable-warning=ExperimentalWarning --test tests/runner-cli.test.ts`
Expected: PASS, every test.

- [ ] **Step 6: Say it in the documents**

- `README.md`, Runner → Settings: after the table, the spec's four `set` examples and a line each for `config` and `remove shop`, and one bullet each for what `set` refuses (a key or a name it does not know, making or taking out an account or a repository, `bypassPermissions`), that a change is laid onto the settings in use and the file is then written whole, and what `remove` leaves and when it refuses. In the `permission_mode` bullet, end with "…only if you write it in the file: `set` refuses to choose it." "After the first `add`, the file lists every setting" becomes "After the first `add` or `set`…". Under Development, the `runner/` line names `settings.ts`.
- `docs/design.md`, Runner: one bullet, "**Changing the settings:**", with the three reasons: one place for the rules, the loaded config as what a change is laid onto (the `claude2` case), and `bypassPermissions` staying by hand.

- [ ] **Step 7: The whole check, then commit**

Run: `npm run typecheck && npm test && npm run build`. Expected: exit 0, no failing test.

```bash
git add runner/index.ts tests/runner-cli.test.ts apps/macos/Tests/PlanDeskCoreTests/Fixtures/config.json README.md docs/design.md
git commit -m "feat: the runner's config, set and remove commands"
```

---

### Task 3: The settings as the window needs them

**Files:**
- Create: `apps/macos/Sources/PlanDeskCore/Settings.swift`, `apps/macos/Tests/PlanDeskCoreTests/SettingsTests.swift`
- Modify: `apps/macos/Sources/PlanDeskCore/RunnerProgram.swift` (`RunnerCommand`), `apps/macos/Sources/PlanDeskCore/ConfigStore.swift`, `apps/macos/Sources/PlanDesk/MenuContent.swift` (`choices`), `apps/macos/Tests/PlanDeskCoreTests/RunnerProgramTests.swift`, `apps/macos/Tests/PlanDeskCoreTests/ConfigTests.swift`

**Interfaces:**
- Consumes: `Fixtures/config.json` (Task 2); `CommandFailed`.
- Produces:

```swift
// RunnerProgram.swift: three more cases
case config                      // arguments ["config"];              summary "Done."
case set(patch: String)          // arguments ["set", "--json", patch]; summary "Saved."
case remove(project: String)     // arguments ["remove", project];      summary: the first line said

// ConfigStore.swift
/// What a picker of "tasks at once" offers: 1 to 8, and `current` when somebody set more by hand.
public static func taskChoices(with current: Int) -> [Int]

// Settings.swift
public enum Delivery: String, Decodable, Sendable { case pr, branch }
public enum HandIn: Hashable, Sendable { case pullRequest, branch, remoteDecides }

/// What the runner's `config` command prints. Keys it does not name are skipped.
public struct SettingsReport: Decodable, Equatable, Sendable {
  public var file: String
  public var config: Values
  public var remoteDelivers: [String: Delivery]   // "remote_delivers"
  public var permissionModes: [String]            // "permission_modes"
  public struct Values: Decodable, Equatable, Sendable {
    public var server: String
    public var maxActiveTasks: Int                // "max_active_tasks"
    public var defaultProfile: String             // "default_profile"
    public var runTimeoutMinutes: Int             // "run_timeout_minutes"
    public var drivers: [String: Account]
    public var repos: [String: Repository]
  }
  public struct Account: Decodable, Equatable, Sendable { public var permissionMode: String; public var strictMCP: Bool }  // "permission_mode", "strict_mcp"
  public struct Repository: Decodable, Equatable, Sendable { public var path: String; public var testCommand: String?; public var deliver: Delivery? }  // "test_command"
  /// From the lines the command printed: the text from the first line that is "{" to the last
  /// that is "}". Throws `CommandFailed` when there is no such object.
  public init(lines: [String]) throws
}

/// The form's values. Accounts and repositories are in the order of their names (`sorted()`).
public struct SettingsDraft: Equatable, Sendable {
  public var server: String
  public var defaultAccount: String
  public var tasksAtOnce: Int
  public var longestRun: Int
  public var accounts: [Account]
  public var repositories: [Repository]
  public struct Account: Equatable, Sendable, Identifiable { public let name: String; public var permissionMode: String; public var onlyPlanDeskTools: Bool; public var id: String { name } }
  public struct Repository: Equatable, Sendable, Identifiable { public let name: String; public let path: String; public var testCommand: String; public var handIn: HandIn; public let remoteDelivers: Delivery; public var id: String { name } }
  public init(_ report: SettingsReport)
  /// The merge patch for `set --json` holding only what differs from `loaded`, with its keys
  /// sorted and its slashes not escaped; nil when nothing differs.
  public func patch(from loaded: SettingsDraft) -> String?
  /// Saving would move the runner to another Plan desk: it stops what it runs.
  public func movesPlanDesk(from loaded: SettingsDraft) -> Bool
  /// `fresh`, with what was changed here since `loaded` put onto it again. For after an add or a remove.
  public func carried(from loaded: SettingsDraft, onto fresh: SettingsDraft) -> SettingsDraft
  /// The modes the window offers an account: all but bypassPermissions, and `current` when it is not one of those.
  public static func permissionChoices(of modes: [String], current: String) -> [String]
}
```

How values compare and go into the patch: `server` with the spaces around it and the slashes at its end taken off; `testCommand` trimmed, and an empty one is `null`; `HandIn` is `"pr"`, `"branch"` or `null`. The patch's keys are the runner's: `server`, `default_profile`, `max_active_tasks`, `run_timeout_minutes`, `drivers.<name>.permission_mode`, `drivers.<name>.strict_mcp`, `repos.<name>.test_command`, `repos.<name>.deliver`.

- [ ] **Step 1: Write the failing tests**

`SettingsTests.swift` (a `@Suite struct`; `report` is `SettingsReport(lines:)` of the fixture's lines, `loaded` is `SettingsDraft(report)`):

| Test | Expectations |
|---|---|
| `reads what the runner's config command prints` | `report.file == "/Users/me/.plandesk/config.json"`; `config.server == "https://desk.example"`, `maxActiveTasks == 3`, `defaultProfile == "claude2"`, `runTimeoutMinutes == 90`; `config.drivers["claude2"] == .init(permissionMode: "plan", strictMCP: true)`; `config.repos["shop"] == .init(path: "/Users/me/code/shop", testCommand: "npm test", deliver: .branch)`; `config.repos["notes"]?.deliver == nil`; `remoteDelivers == ["shop": .pr, "notes": .branch, "gone": .branch]`; `permissionModes == ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"]` |
| `a line that is not part of the settings, before or after them, is skipped` | `SettingsReport(lines: ["(node:1) Warning: something"] + lines + ["", "done"]) == report` |
| `output without settings says so` | `SettingsReport(lines: ["hello"])` throws `CommandFailed`, and its message contains `config` |
| `the draft is the form's values, accounts and repositories by name` | `loaded.accounts.map(\.name) == ["claude", "claude2"]`; `loaded.repositories.map(\.name) == ["gone", "notes", "shop"]`; `shop.handIn == .branch`, `shop.remoteDelivers == .pr`; `notes.handIn == .remoteDecides`, `notes.testCommand == ""`; `loaded.tasksAtOnce == 3`, `loaded.longestRun == 90`, `loaded.defaultAccount == "claude2"` |
| `saving sends only what was changed` | `loaded.patch(from: loaded) == nil`; with `defaultAccount = "claude"`: `{"default_profile":"claude"}`; with `tasksAtOnce = 5`, `longestRun = 60`, `claude.permissionMode = "acceptEdits"`, `claude2.onlyPlanDeskTools = false`, `notes.testCommand = " make check "`, `shop.testCommand = ""`, `shop.handIn = .remoteDecides`, exactly: `{"drivers":{"claude":{"permission_mode":"acceptEdits"},"claude2":{"strict_mcp":false}},"max_active_tasks":5,"repos":{"notes":{"test_command":"make check"},"shop":{"deliver":null,"test_command":null}},"run_timeout_minutes":60}`; with `notes.handIn = .pullRequest`: `{"repos":{"notes":{"deliver":"pr"}}}` |
| `what only looks different is not a change` | with `server = " https://desk.example/ "` and `notes.testCommand = "   "`: `patch` is nil and `movesPlanDesk` is false; with `server = "https://other.example"`: `{"server":"https://other.example"}` and `movesPlanDesk` is true |
| `a name with a dot or a quote is its own key in the patch` | from a report whose one repository is named `my.shop "x"`, with `testCommand = "t"`: the patch, read back with `JSONSerialization`, has `repos` with the one key `my.shop "x"` holding `["test_command": "t"]` |
| `the window offers every permission mode but bypassPermissions, and shows it for an account that has it` | `permissionChoices(of: report.permissionModes, current: "auto") == ["acceptEdits", "auto", "manual", "dontAsk", "plan"]`; with `current: "bypassPermissions"` the same list plus `"bypassPermissions"` last; a draft whose account is on `bypassPermissions`, with only `tasksAtOnce` changed, makes a patch with no `drivers` key |
| `after adding or removing a repository, what was typed is carried onto the new list` | `draft` is `loaded` with `server = "https://other.example"` and `notes.testCommand = "make"`; `fresh` is `loaded` without `gone` and with a repository `new`; `draft.carried(from: loaded, onto: fresh)` has `server == "https://other.example"`, repositories named `["new", "notes", "shop"]`, `notes.testCommand == "make"`, and `shop` equal to `fresh`'s |

In `RunnerProgramTests.swift`: `arguments(for: .config) == start + ["config"]`; `arguments(for: .set(patch: #"{"paused":true}"#)) == start + ["set", "--json", #"{"paused":true}"#]`; `arguments(for: .remove(project: "my shop")) == start + ["remove", "my shop"]`; `RunnerCommand.set(patch: "{}").summary(of: ["Set paused: true"]) == "Saved."`; `RunnerCommand.remove(project: "shop").summary(of: [#"Removed "shop" from the config."#, "The runner starts nothing more for it."]) == #"Removed "shop" from the config."#`.

In `ConfigTests.swift`: `ConfigStore.taskChoices(with: 2) == Array(1...8)` and `ConfigStore.taskChoices(with: 12) == Array(1...8) + [12]`.

- [ ] **Step 2: Run them and see them fail**

Run: `cd apps/macos && swift test`
Expected: the build of the tests FAILS: `SettingsReport`, `SettingsDraft`, `taskChoices` and the three cases are not there.

- [ ] **Step 3: Implement `Settings.swift`, the three cases, and `taskChoices`**

The patch is made with `JSONSerialization` (`.sortedKeys`, `.withoutEscapingSlashes`) from dictionaries, with `NSNull` for `null`. `MenuContent.choices` becomes `ConfigStore.taskChoices(with: model.config.maxActiveTasks)`. `AppModel.output(of:)` handles the three cases as it handles `.login` and `.add`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `cd apps/macos && swift build && swift test`
Expected: PASS, every test, and no warning from the build.

- [ ] **Step 5: The whole check, then commit**

Run: `npm run typecheck && npm test && npm run build`. Expected: exit 0.

```bash
git add apps/macos/Sources apps/macos/Tests
git commit -m "feat: the app reads the runner's settings and makes the change to save"
```

---

### Task 4: The window

**Files:**
- Create: `apps/macos/Sources/PlanDesk/SettingsModel.swift`, `apps/macos/Sources/PlanDesk/SettingsView.swift`, `apps/macos/Sources/PlanDesk/SettingsWindow.swift`
- Modify: `apps/macos/Sources/PlanDesk/AppModel.swift`, `apps/macos/Sources/PlanDesk/MenuContent.swift`, `README.md` (The menu bar app), `docs/design.md` (the menu bar app bullet)

**Interfaces:**
- Consumes: everything Task 3 produces; `MenuSummary(state:).headline`; `RunnerState.status` (`running`, `profiles`).
- Produces:

```swift
// AppModel.swift
/// Runs one command of the runner; one at a time for the menu and the window together.
/// Throws CommandFailed("Another command of the runner is still running. Try again when it is over.") while one runs.
func run(_ command: RunnerCommand) async throws -> [String]
/// The folder chosen in the "Add repository" panel; nil when the panel was cancelled.
func chooseRepository() -> URL?
func openSettings()

// SettingsModel.swift
@Observable final class SettingsModel {
  init(app: AppModel)
  private(set) var loaded: SettingsDraft?
  var draft: SettingsDraft?                 // nil: nothing to edit, `problem` says why
  private(set) var modes: [String]
  private(set) var problem: String?         // the runner's sentence
  var canSave: Bool { get }                 // a draft that makes a patch, and no command running
  func load() async                         // `config`
  func save() async -> Bool                 // asks first when it moves Plan desk and agents run; `set --json`; then load()
  func revert() async                       // load()
  func addRepository() async                // the panel, `add`, then load() and carry the draft
  func remove(_ name: String) async         // asks first; `remove`, then load() and carry the draft
}

// SettingsWindow.swift
/// The one settings window: made at the first opening and kept. It comes to the front as the
/// "Add repository" panel does, and asks before it closes with changes that are not saved.
final class SettingsWindow: NSObject, NSWindowDelegate { init(app: AppModel); func show() }
```

There are no unit tests in this task: the target is the views, and every decision they show is Task 3's and tested there. The check is the build and the list in Step 4.

- [ ] **Step 1: `AppModel`**

`start(_:saying:)` goes through `run(_:)`, so `busy` is one switch for both. `addRepository()` uses `chooseRepository()`. `openSettings()` makes the `SettingsWindow` once and calls `show()`.

- [ ] **Step 2: `SettingsModel` and `SettingsWindow`**

- A save that the runner refuses keeps the draft and puts the runner's sentence in `problem`. A `config` that fails (no runner path, a file that does not load) leaves `draft` nil with the sentence.
- The three questions are `NSAlert`s run as the panel is run (`runModal`):
  - Save, when `movesPlanDesk` and `app.state.status?.running.count` is above 0: "Move the runner to another Plan desk?", with "The runner stops the N agents it runs now and starts over with <address>. It may need a sign-in there.", buttons **Move** and **Cancel**.
  - Remove: `Remove "<name>"?`, with "The runner starts nothing more for it. Its folder, its branches and its worktrees stay.", buttons **Remove** and **Cancel**.
  - Closing while `canSave`: "Save the changes to the settings?", buttons **Save**, **Don't Save**, **Cancel**. Save closes only when the save went through.
- `show()` loads again when there are no unsaved changes, calls `NSApplication.shared.activate()`, and brings the window to the front. `isReleasedWhenClosed` is false.

- [ ] **Step 3: `SettingsView` and the menu item**

A grouped `Form` in three sections, as the spec's sketch:
- **General:** Plan desk (text; under it the menu's headline), Default account (the account names), Tasks at once (`ConfigStore.taskChoices`), Longest run (a whole number, then "minutes").
- **Accounts:** per account its name, its `detail` from the status when the runner runs, Permission (`permissionChoices`; `bypassPermissions` is labelled "bypassPermissions (set in the file)"), and **Only Plan desk's tools**.
- **Repositories:** per repository its name and path, Test command, Hand in ("Pull request", "Branch on this Mac", "As the remote decides: pull request" or "…: branch on this Mac" by `remoteDelivers`), and **Remove**; then **Add repository…**.
- Under the form: `problem` when there is one, then **Revert** and **Save** (the default button, enabled by `canSave`). With no draft, only the sentence.

In `MenuContent`, after **Add repository…**: `Button("Settings…") { model.openSettings() }` with `.keyboardShortcut(",")`. It is enabled without a runner path too: the window then says why there is nothing to edit.

- [ ] **Step 4: Build it and try it, against a scratch home**

From the worktree's root:

```bash
(cd apps/macos && swift build && swift test)
export PLANDESK_HOME=<a new folder in the scratchpad>      # the script writes it into the app
npm run runner -- add <a scratch git repository>
apps/macos/scripts/bundle.sh
apps/macos/build/PlanDesk.app/Contents/MacOS/PlanDesk     # a second icon beside the owner's; stop it by its process id afterwards
```

Expected: the build has no warning and every test passes. Then, on screen (drive it if the owner has allowed that, otherwise hand this list to the owner as their check):
1. **Settings…** opens one window, in front; choosing it again shows the same window.
2. Each control saves what it says: after **Save**, `npm run runner -- config` shows the value, and the window shows it again.
3. An address without `http://` keeps the draft and shows the runner's sentence.
4. **Revert** puts back what the file says. Closing with a change asks Save, Don't Save, Cancel.
5. **Remove** asks first; after it the list is shorter, and a test command typed before is still in its field.
6. Hand-written `"permission_mode": "bypassPermissions"` shows as that account's choice; picking another mode and saving takes it out of the picker.

- [ ] **Step 5: Say it in the documents**

- `README.md`, The menu bar app: the menu's list gains **Settings…**; the "It never talks to Plan desk" bullet says the window works through `config`, `set` and `remove`; one new bullet, "**Settings…**", says what the window holds, that changes are saved together with **Save**, and what stays elsewhere (`bypassPermissions` and a third account in the file; **Run by**, **Model** and **Effort** in the web app).
- `docs/design.md`, the menu bar app bullet: Save instead of applying each change at once (the runner acts on every write), and the question before another Plan desk.

- [ ] **Step 6: The whole check, then commit**

Run: `npm run typecheck && npm test && npm run build && (cd apps/macos && swift build && swift test)`. Expected: exit 0.

```bash
git add apps/macos/Sources README.md docs/design.md
git commit -m "feat: a settings window in the menu bar app"
```
