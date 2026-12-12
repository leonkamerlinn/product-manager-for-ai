# Runner settings in the menu bar app (design)

Builds on `2026-12-11-runner-design.md`, which allows the app one window: "no window besides a settings sheet".

## Why

The owner runs the runner from the menu bar app. The app changes two settings today (**Pause** and **Maximum tasks at once**) and adds repositories; every other setting is changed by editing `~/.plandesk/config.json` by hand. On the first day of use that was in the way twice: the Plan desk address (the app opened `127.0.0.1` because no address was set) and the default account (the default was the account that is signed out of Claude). A repository's test command, which decides whether the hand-in check runs any tests, can also be set only in the file.

The owner wants to change the settings in the app.

## Goals

- A **Settings…** window in the menu bar app for: the Plan desk address, the default account, how many tasks run at once, the longest run; per account the permission mode and `strict_mcp`; per repository the test command, how work is handed in, and removing it.
- The same changes from the command line, because the window works through the runner's own commands.
- One place for the rules. The runner decides what a valid setting is and says what is wrong; the app repeats its sentence.

## Non-goals

- **Run by**, **Model** and **Effort**: they are per task and stay in the web app.
- Adding or removing an account: by hand in the file, as today.
- An account's `command`, `config_dir` and `mcp_server` in the window. They are set once; `set` changes them.
- Choosing `bypassPermissions` in the window (see Anti-goals).
- Whether an account is signed in to Claude (see Later).
- Changing what **Open Plan desk** does when no Plan desk answers.

## Anti-goals

- **`bypassPermissions` one click away.** The rule of the runner design stands: it is never a default, and it is used only if the owner writes it in the file. The window never offers it, and `set` refuses to choose it.
- **A hand-written value lost without a word.** A setting the window cannot offer (`bypassPermissions`, more than 8 tasks at once) is shown as it is and stays until the owner picks something else.
- **A file the runner refuses.** Nothing the window does may leave `config.json` in a state the runner does not load.
- **A second copy of the rules in Swift.** Ranges, the list of permission modes and the defaults of the two ready accounts live in `runner/config.ts` only.
- **Stopping agents by accident.** Another Plan desk address stops everything that runs; the owner confirms it first.

## Constraints

- No new dependency in `package.json`; the Swift package keeps having none.
- The app never talks to Plan desk. It reads `status.json`, and for everything in this design it runs the runner's commands.
- The app builds with the command line tools alone (no Xcode): `@State` cannot be used there, as `PlanDeskApp.swift` notes.
- `permission_mode` keeps its default, `auto`.
- The runner's commands write the whole file (`saveConfig`), as `add` does today: the layout is the runner's. A key the runner does not know is kept (its schema lets unknown keys through). The menu's **Pause** and **Maximum tasks at once** keep editing their one value in place.
- A runner is live on the owner's Mac, started by launchd from the main checkout, and it serves real projects. Build this in a git worktree, and try the window against a scratch `PLANDESK_HOME`, never against `~/.plandesk`.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| A. The app edits the file itself, its one-value text edit extended to nested keys | Keeps the file's layout. But the rules and the defaults exist twice, the Swift copy is tested only on a Mac, and the command line gains nothing | Rejected |
| B. The app rewrites `drivers` and `repos` whole with the edit it has | Less code than A, and the layout inside those two objects is lost anyway. The same second copy of the rules and the defaults | Rejected |
| **C. The runner gets `config`, `set` and `remove`; the window is a form over them** | The rules stay in one place and are tested by CI; the same changes work from a terminal; the app stays thin, as the runner design wants it. A save starts Node (about half a second), and the window needs the runner's path, as **Sign in…** and **Add repository…** already do | **Chosen** (the owner left the how to the builder) |

**Decided with the owner:** the window holds everything listed under Goals, not only the three top-level values.

## Design

### Runner commands (`runner/`)

Three commands, in `runner/index.ts`, with the rules in `runner/config.ts`.

**`config`** prints one JSON object, and nothing else, on stdout:

```json
{
  "file": "/Users/me/.plandesk/config.json",
  "config": { "server": "…", "max_active_tasks": 2, "default_profile": "claude", "paused": false, "run_timeout_minutes": 120, "drivers": { "claude": { … }, "claude2": { … } }, "repos": { "shop": { "path": "…" } } },
  "remote_delivers": { "shop": "pr" },
  "permission_modes": ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"]
}
```

- `config` is what the runner uses: the file's values with the default for everything it leaves out (`loadConfig`). Keys the runner does not know are in it too; a reader skips what it does not know.
- `remote_delivers` says, for every repository, what its remote decides (`deliveryOf`, as `doctor` asks it), whatever its `deliver` says: the window needs it to name what "as the remote decides" is. A repository whose folder cannot be asked is `"branch"`, as in `doctor`.
- `permission_modes` is every mode the runner accepts.
- A file that does not load: exit code 1 and the sentence `loadConfig` throws, as every command that fails.

**`set`** changes settings, in three forms:

```sh
npm run runner -- set default_profile claude2
npm run runner -- set repos.shop.test_command "npm test"
npm run runner -- set repos.shop.test_command --default     # back to the default; an optional value is taken out
npm run runner -- set --json '{"server":"https://desk.example","repos":{"shop":{"deliver":null}}}'
```

- A key is a dotted path. The settings are `server`, `max_active_tasks`, `default_profile`, `paused` and `run_timeout_minutes`; `drivers.<name>.<field>` with the fields `command`, `config_dir`, `permission_mode`, `mcp_server`, `strict_mcp`; and `repos.<name>.<field>` with `test_command` and `deliver`. The field is what follows the last `.`, and the name is everything between: a project named `my.shop` is `repos.my.shop.test_command`.
- `--json` takes a JSON merge patch (RFC 7386): several settings in one write, `null` for "back to the default". The window uses this form.
- **What a change is laid onto:** the config as the runner loads it (the object `config` prints), which is then written whole. Not the file as it stands: an account in the file takes the place of the ready account of that name, so a file that held only `drivers.claude2.permission_mode` would lose that account's `config_dir` and run the other account's sign-in.
- **Back to the default** (`--default`, or `null` in a patch) gives what a folder with no config file has for that key (`defaultConfig()`): the default of a top-level setting, the ready account's own value for a field of `claude` or `claude2`. Where that has no value (a repository's `test_command` and `deliver`, a third account's `config_dir`) the key is taken out; a third account's other fields get the defaults every account has.
- In the one-value form the value is read by the kind of the setting: a whole number for `max_active_tasks` and `run_timeout_minutes`, `true` or `false` for `paused` and `strict_mcp`, text for the rest (so `set repos.shop.test_command true` sets the command `true`).
- **Only known settings.** A key that is not one of the above is refused, with the keys there are: the schema lets unknown keys through, so a mistyped key would be written, change nothing, and say it worked.
- **Only the accounts and repositories there are.** The name must be one of the loaded config's: an unknown one is refused, with the names there are (a mistyped `drivers.cluade2.…` would otherwise make a third account on the first account's sign-in). `set` makes no account and no repository, and takes none out, in either form: `"repos": {"shop": null}`, `"drivers": null` and the like are refused. A repository comes with `add` and goes with `remove`; its `path` is changed by removing it and adding it again. A third account is written in the file by hand.
- **`set` does not choose `bypassPermissions`.** A change that would make an account's `permission_mode` `bypassPermissions` is refused in both forms, and the sentence says it is chosen only by hand, in the file it names. An account that has it already keeps it through every other change, and `set` can take it away. This keeps the README's sentence true ("it is used only if you write it in the file") and keeps the mode more than one command away from an agent that has a shell.
- **All or nothing.** The result is checked with the rules the runner loads the file with. One wrong value: nothing is written, exit code 1, and the sentence names the key, without the file's path in front (`run_timeout_minutes must be a whole number of minutes from 1 to 1440.`).
- **A file that does not load is left alone**, as `add` leaves it: rewriting it would lose what it says.
- A change that changes nothing writes nothing (a write wakes the running runner) and says so.
- It says each key it changed with its new value, then that a running runner picks it up in a few seconds. A changed `server` also says that a running runner stops what it runs and starts over with the new Plan desk.

**`remove <project>`** takes a repository out of `repos`.

- It refuses while a step of that project runs: a fresh `status.json` lists it (`isFresh`, the test the `status` command uses for "the runner is running"). The sentence names the task and says to remove the repository when the step is over, or to pause first.
- An unknown name is refused, with the names there are.
- It says what it did and what it did not: the runner starts nothing more for the project, and the folder, its branches and its worktrees under `~/.plandesk/worktrees` are left as they are (the runner no longer tidies the worktrees of a project it does not serve).

### The window (`apps/macos/`)

A new menu item, **Settings…**, opens one window. It comes to the front as the **Add repository…** panel does (the app has no Dock icon).

```
Plan desk Settings
 General
   Plan desk         [https://pm-34-7-55-228.sslip.io      ]
                     Connected
   Default account   [claude2 ▾]
   Tasks at once     [2 ▾]
   Longest run       [120] minutes
 Accounts
   claude    2.1.346 (Claude Code)     Permission [auto ▾]   ☐ Only Plan desk's tools
   claude2   2.1.346 (Claude Code)     Permission [auto ▾]   ☐ Only Plan desk's tools
 Repositories
   trading-algorithms   /Users/me/code/trading-algorithms
        Test command [npm test            ]   Hand in [Pull request ▾]      [Remove]
   clickshield          /Users/me/code/clickshield
        Test command [                    ]   Hand in [As the remote decides: pull request ▾]   [Remove]
   [Add repository…]
                                                          [Revert]  [Save]
```

- **Loading.** Opening the window runs `config` and fills the form. The line under the address is the menu's headline (`MenuSummary`), from `status.json`. Each account's line is its `detail` from `status.json` when the runner is running.
- **A draft, then Save.** The form is a draft. **Save** is enabled when the draft differs from what was loaded, and runs one `set --json` with only the values that were changed, so a change made elsewhere meanwhile (the menu's **Pause**, an `add`) is kept. After a save the form loads again. **Revert** loads again without saving. Closing the window with unsaved changes asks: Save, Don't Save, Cancel.
- **Why not apply at once:** the runner acts on every write of the file, and a half-typed address or command is a setting too.
- **A refused save** shows the runner's sentence in the window and keeps the draft.
- **Another Plan desk while agents run.** When the address changes and `status.json` lists running tasks, Save first asks: the runner stops those N agents and starts over with the new Plan desk, which may need a sign-in.
- **Default account:** the names of `config.drivers`.
- **Tasks at once:** 1 to 8, plus the file's value when it is higher, as the menu's picker.
- **Longest run:** whole minutes. The runner checks the range.
- **Permission:** `permission_modes` without `bypassPermissions`. An account whose file value is `bypassPermissions` shows it as its current choice, marked as set in the file; once another mode is saved it cannot be chosen again here.
- **Only Plan desk's tools** is `strict_mcp`.
- **Test command:** text; empty means none (`null` in the patch).
- **Hand in:** Pull request (`pr`), Branch on this Mac (`branch`), or As the remote decides, which names what that is from `remote_delivers` (`null` in the patch).
- **Add repository…** and **Remove** act at once, without Save: Add is the menu's action, Remove asks first and then runs `remove`. The list loads again after either; what the draft holds for the other fields stays.
- **No runner path** (an app not built by `scripts/bundle.sh`), or a file that does not load: the window shows the sentence and nothing to edit.

The form's logic is plain values in `PlanDeskCore`, tested without a window: reading what `config` prints, the draft, the patch a draft makes (only what changed; an empty command and "as the remote decides" as `null`), the permission choices, and the arguments of the three commands. The views in `PlanDesk` stay thin.

### Documentation

- `README.md`: the three commands under Runner → Settings, and the window under The menu bar app (what it changes and how; the bullet that says what the app writes).
- `docs/design.md`: why the window goes through the runner's commands, Save instead of apply at once, and the `bypassPermissions` rule.

## Verification

- `npm run typecheck`, `npm test`, `npm run build`; `swift test` in `apps/macos`. Tests come first.
- Runner tests, with a scratch home: `config` (defaults filled in, `remote_delivers` also for a repository with a `deliver` of its own, a broken file); `set` in its three forms (a number, a boolean, text, `--default`, a patch with several keys and a `null`); a change to `claude2` on a file that does not name it keeps its `config_dir`, and `--default` on that `config_dir` gives the ready one back; an unknown key; an unknown account or repository name; a patch that would make or take out an account or a repository; `bypassPermissions` refused in both forms, kept through another change, and taken away; a wrong value writes nothing; a broken file is left alone; a change that changes nothing writes nothing; a key the runner does not know survives a `set`; `remove` (done, unknown name, refused while a step runs, allowed when the status file is stale).
- App tests: the items under "The form's logic" above.
- By hand, with the bundled app and a scratch `PLANDESK_HOME`: the window opens in front, each control saves what it says, a wrong address shows the runner's sentence, Revert and the close question work, Remove asks.

## Later, not in this design

- `doctor` does not check whether an account is signed in to Claude: it said "Nothing is wrong" with the default account signed out. A check there (and a line in the window) is its own change.
- A third account from the window.

## Left to the builder

- How the window is hosted (a SwiftUI scene or an AppKit window), within the toolchain constraint.
- The layout, the help texts, and the wording of the confirmations, in the plain style of the menu.
- Where **Settings…** stands in the menu, and its shortcut.
- The names of the Swift types and of the functions in `runner/config.ts`.
- How `set` prints a changed value.
