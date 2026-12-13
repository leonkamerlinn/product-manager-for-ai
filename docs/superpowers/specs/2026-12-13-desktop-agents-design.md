# The Agents window: watching the runner's agents in the macOS app (design)

Phase 1, `docs/promt.md` ("Live Agent & Git View (macOS app)"), as the owner set it on 13 Dec 2026. It replaces the web version built on 12 Dec and reverted on 13 Dec (`5b44b42`): the owner wants this in the desktop app, not in the web app. The merge and push guard and the per-account tool servers of that work come back unchanged (this branch's first commits); this document is about the view.

## Why

The owner wants to watch the runner's agents work on their Mac the way Cursor or Claude Code's desktop app shows an agent: what it thinks, reads, edits and runs, and where its work stands in git (branch, worktree, commits, diff). The runner already runs every agent on that Mac and keeps every run's log there, so the view needs nothing from the server.

## Decided with the owner (13 Dec 2026)

- **In the macOS menu bar app, not the web app.** Nothing of it goes to the server.
- **Shown in full, except what secret files hold** (`.env`, keys, credentials): whole outputs and whole diffs, no blanking of secret shapes.
- **Four buttons:** open the task's worktree in Finder, in the editor (Cursor or VS Code), in Terminal; open the task in Plan desk.
- **The merge block and the tool servers come back** as they were reviewed.
- **When it is built, tested and reviewed:** merge into main, push (deploy), restart the runner, rebuild the app, without asking again.

## Goals

- An **Agents** window in the menu bar app: runs on the left (running first, then recent), the selected run's activity in the middle, its task's git state on the right, live.
- The app keeps its rule: it never talks to Plan desk. It reads files the runner writes, and starts Finder, the editor, Terminal and the browser.

## Non-goals

- Stopping or steering an agent from the window ("Message Claude" does the steering).
- Runs started by hand with `/pm:work`.
- Anything on the server or in the web app.
- Screenshots the agent takes (an image shows as "[image]").

## Anti-goals

- The view must not slow or stop a run: the runner never waits on it, and an error writing it is dropped.
- The view must not take a git lock the agent needs.
- The app must stay responsive with long runs: it reads the feed incrementally, never the whole file again.

## Approaches

| Option | Trade-off | Decision |
|---|---|---|
| **The runner writes each run's feed and the task's git state as files beside its logs; the app reads them** | One reader of the CLI's stream (the runner's, in TypeScript, tested), a stable file format the Swift tests check byte for byte against the runner's own output, as `status.json` is | **Chosen** |
| The app reads the CLI's raw logs and runs git itself | No runner change, but a second parser of Claude Code's stream in Swift, which breaks when the CLI changes its events | Rejected |
| The app reads the web version's server routes | Breaks the app's rule (it never talks to Plan desk) and needs a sign-in | Rejected |

## Design

### The runner (`runner/`)

Most of it comes back from the web version's history (`01f80ec`, `593221b` and their fixes up to `6afd3db`), with the server sending replaced by files:

- **The feed file:** `~/.plandesk/logs/task-<id>/<run>.feed.jsonl`, beside the run's log `<run>.jsonl`. One JSON line per entry, `{"seq", "at", "kind", "data"}`, the kinds of the web version (`run`, `thinking`, `text`, `tool`, `edit`, `result`, `gate`). Lines are appended as the CLI streams, each whole; the app reads only complete lines.
  - The first line is a `run` start: the step, account, model, effort, new or resumed session, and for the window the task's id, title and project, its page in Plan desk (`<server>/#/t/<id>`), its worktree, branch and base.
  - The last line is a `run` end: how it ended (`ok`, `failed`, `stopped`, `limit`), the failure in words, how long, cost and tokens.
- **What an entry holds:** the web version's `entriesOf`, with whole texts and outputs (not the first 40 lines), each entry's text bounded at 512 KB (marked cut beyond) so one runaway output cannot fill the disk or stall the app. No secret-shape blanking (the owner's choice).
- **Secret files:** the web version's final rule stays. A call that reads, prints or writes a secret file (`.env*`, `credentials.*`, `…/credentials`, `secret(s).*`, `secrets/`, `id_rsa` and kin, `.npmrc`, `.netrc`, `.pgpass`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, keystores), or prints the environment, gets no answer text; a command naming one shows its program only; another tool its path only; an edit of one no diff; an answer whose output names one is withheld whole.
- **The git file:** `~/.plandesk/logs/task-<id>/git.json`, the web version's snapshot, same shape: the branch against the gate's base, ahead and behind, the worktree, the commits, and every file changed since the merge base, committed or not (staged, unstaged and untracked included), each with one diff against the base and an `uncommitted` mark. Written whole and renamed into place. Taken after a tool that may change files, at most every 5 seconds, and when a run ends. Git only reads (`GIT_OPTIONAL_LOCKS=0`, `--no-textconv --no-ext-diff`, `-z`); untracked entries that are not plain files inside the worktree are listed, never read. Diffs up to 1 MB a file and 8 MB in all; past that, listed only.
- **Never in the way:** every write is in a `try`; the feed is written synchronously per line (a line is small), the snapshot in the background.

### The menu bar app (`apps/macos/`)

- **Opening:** a menu item **Agents…** (⌘⇧A while the menu is open), and each running task in the menu opens the window at its run (the task's newest feed file: `status.json` stays as it is).
- **The window** (AppKit window hosting SwiftUI, kept between openings, like the settings window), three columns:

```
┌ Agents ───────────────────────────────────────────────────────────────────────────┐
│ RUNNING              │ #33 Tooling: one npm run check   Building · claude2 · 3 min  │
│ ● #33 Tooling: one…  │ [Open in Plan desk]                                          │
│   private-transfer   │──────────────────────────────────┬───────────────────────────│
│   Building · 3 min   │ 💭 The language build stamps…    │ pm/33-tooling… ← origin/… │
│ RECENT               │ 📄 Read package.json             │ 2 ahead · 0 behind        │
│   #31 Chart: sync…   │ ✏️ Edit package.json  +2 −0    ▸ │ ~/.plandesk/worktrees/…   │
│   clickshield · done │ ▶ npm run check  ✓            ▸ │ [Finder][Editor][Terminal]│
│   #29 …              │ 🔧 report_progress "…"           │ a1b2c3d Add check         │
│                      │ 💬 Pushing the branch next.      │ M package.json  +2 −0   ▸ │
│                      │ ● working…     [Jump to latest]  │ M README.md     +1 −0   ▸ │
└──────────────────────┴──────────────────────────────────┴───────────────────────────┘
```

  - **Runs:** running ones first (from `status.json`), then the 50 newest other runs from the feed files, newest first. Each: task number and title, project, step in words, account, when, and how it ended.
  - **Activity:** the run's entries as rows: thinking (dimmed), what the agent says, each tool call (a command in monospace), its answer folded under it with the whole output (selectable), each edit with its coloured diff, the hand-in check. It follows the newest entry until the owner scrolls up; **Jump to latest** brings it back.
  - **Git:** the task's snapshot: branch ← base, ahead and behind, the worktree with the three buttons, commits, changed files; a file opens its diff.
- **Live:** the window's model reads new complete lines of the selected run's feed every second (from the byte where it stopped), the list of runs every 2 seconds, and the git file again when its modification time changes. Nothing is read while the window is closed.
- **The buttons:** Finder shows the worktree folder; the editor is Cursor when installed (bundle id `com.todesktop.230313mzl4w4u92`), else VS Code (`com.microsoft.VSCode`), else the button is greyed with a tooltip; Terminal opens a window in the folder; Plan desk opens the task's page from the run's start line.
- **Command line tools only:** no `@State`, `@Bindable`, `@Environment`, `@FocusState`; bindings to `@Observable` models.

### What is tested

- **Node:** the feed's entries (the web version's tests, now whole outputs within 512 KB and no shape blanking, secret files withheld); the git snapshot (the web version's tests with the new limits); the run's watch writes a feed file and a git file; the loop: a run through the stand-in CLI leaves a feed file with a start, thinking, a tool call and an end; a written feed file and git file equal the Swift fixtures byte for byte.
- **Swift:** the fixtures decode; the feed reader reads only complete lines, from where it stopped, and starts over when the file is replaced; the runs are listed running first, then newest; a diff's rows; the editor choice; the task page's address.
- **By the owner:** the window during a real run.

### Shipping

The runner and the app run from the main checkout (`/Users/leon/Leon/product-manager-for-ai`): the LaunchAgent starts its `runner/index.ts`, and `bundle.sh` writes that checkout's paths into the app. So: fast-forward the main checkout's `main`, push (deploy), wait until the runner runs no step (at most 30 minutes, then restart anyway), restart the runner, build the app in the main checkout, quit the running app by its process id, and open the new one.

## Decided by the builder

- 512 KB per entry, 1 MB per file diff and 8 MB of diffs in a snapshot; the 50 newest runs in the list.
- Feed files stay with the run logs (nothing new removes them).
- ⌘⇧A for Agents….
- From the builder check (13 Dec): the git file keeps the web version's model; a running task opens its newest feed file; shipping waits for no running step (30 minutes at most).
