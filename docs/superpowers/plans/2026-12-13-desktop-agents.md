# The Agents window Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The runner writes each run's feed and the task's git state to files in `~/.plandesk/logs`, and the macOS menu bar app shows them live in an Agents window.

**Architecture:** The web version's runner code (`git show 6afd3db:runner/feed.ts`, `gitView.ts`, `watch.ts`, `redact.ts`) comes back with the HTTP sending replaced by files: a `<run>.feed.jsonl` per run and a `git.json` per task. The Swift core reads those files (incrementally for the feed); the app's window shows them.

**Tech Stack:** TypeScript on Node 24 (`node:test`), Swift 6.2 package (Swift Testing), SwiftUI hosted in AppKit windows.

**Spec:** `docs/superpowers/specs/2026-12-13-desktop-agents-design.md`

## Global Constraints

- No new dependency in `package.json`; the Swift package keeps none.
- The app never talks to Plan desk; it reads files and opens Finder, the editor, Terminal and the browser.
- Swift app code: no `@State`, `@Bindable`, `@Environment`, `@FocusState` (command line tools build); bind to `@Observable` models with `Binding { } set: { }`.
- Tests never start the real `claude`, never touch `~/.plandesk`; temporary folders only. Nothing is shown on the owner's screen during checks.
- Limits (spec): an entry's text at most 512 000 characters (marked `cut`); a file's diff at most 1 000 000 bytes, 8 000 000 in a snapshot; a snapshot at most every 5 s; the 50 newest runs listed; the feed read every 1 s, the runs every 2 s.
- Secret files (spec's list) are never shown; no secret-shape blanking.
- After every task: `npm run typecheck`, `npm test`, `npm run build`; Swift tasks also `cd apps/macos && swift build && swift test`.

## Review Focus

1. **A run whose CLI writes a huge output** (a 50 MB log printed by a command): the entry is cut at 512 000 characters and marked, the feed file stays small, the run never waits. Test in Task 1.
2. **The app reading a feed file while the runner writes it:** a line half written must not be read as an entry; the next read picks it up whole. Test in Task 3.
3. **A runner restart starts a new feed file and an old one ends without an end line:** the list shows the old run as ended (not running) once its task is not in `status.json`. Test in Task 3.
4. **A worktree that is gone** (the task done and its folder removed): the buttons and the git column say so instead of failing. Test in Task 3 (the model), checked by eye in Task 4.
5. **File names with spaces, `ü` and quotes in the git file and in Finder/Terminal/editor paths.** Test in Task 2 (snapshot) and Task 3 (decoding).

---

### Task 1: The runner writes each run's feed

**Files:**
- Create: `runner/secretFiles.ts` (from `6afd3db:runner/redact.ts`, the secret-file part only), `runner/feed.ts` (from `6afd3db`), `runner/watch.ts`
- Modify: `runner/drivers.ts` (`RunSpec.onEvent`, `streamReader(mcpServer, onEvent?)` as in `01f80ec`), `runner/run.ts` (`RunDeps.watch` factory as in `01f80ec`), `runner/loop.ts` (make the watch), `tests/support/fake-claude.ts` (real-shaped events in work mode, as in `01f80ec`)
- Test: `tests/runner-feed.test.ts` (from `6afd3db`, adapted), `tests/runner-loop.test.ts` (one test)
- Docs: `README.md` (Runner: "Watching a run"), `docs/design.md` (Runner)

**Interfaces:**
- Produces:
  - `namesSecretFile(text: string): boolean`, `mentionsSecretFile(text: string): boolean` in `secretFiles.ts`.
  - In `feed.ts`: `type FeedKind = 'run' | 'thinking' | 'text' | 'tool' | 'edit' | 'result' | 'gate'`; `interface FeedEntry { seq: number; at: string; kind: FeedKind; data: Record<string, unknown> }`; `interface FeedState { tools: Map<string, string>; secret?: Set<string> }`; `entriesOf(event, state): Omit<FeedEntry, 'seq' | 'at'>[]` (whole texts, results whole not 40 lines, each text field at most `ENTRY_MAX = 512_000` characters with `data.cut = true` when cut, no shape blanking); `feedLine(entry: FeedEntry): string` (JSON, one line, `\n`, U+2028/2029/0085 escaped as `config` does).
  - In `watch.ts`: `feedPath(home: string, taskId: number, runId: string): string` (`logs/task-<id>/<runId>.feed.jsonl`); `interface RunWatch { started(o: { worktree: string; branch: string; base: string }): void; event(e: Record<string, unknown>): void; ended(o: RunOutcome): Promise<void> }`; `watchRun(o: { home: string; taskId: number; runId: string; step: string; profile: string; model: string | null; effort: string | null; resumed: boolean; title: string; project: string; taskUrl: string; now?: () => number; snapshotEveryMs?: number }): RunWatch`. `started` writes the `run` start line: `{ phase: 'start', step, profile, model, effort, resumed, task_id, title, project, task_url, worktree, branch, base }`; `ended` writes `{ phase: 'end', outcome, detail, duration_ms, cost_usd, tokens }`.

- [ ] **Step 1: Write the failing tests.** Bring back `6afd3db:tests/runner-feed.test.ts`, keep the `entriesOf` and secret-file tests, drop the sender and shape-blanking tests, and change: a tool result of 100 lines comes back whole; a Write of 1 MB gives an edit entry cut at 512 000 characters with `cut: true`; `password=hunter2` in an ordinary result is shown as it is. Add:

```ts
test('watchRun writes a start, the entries and an end to the run's feed file', async () => { /* home = tmp; watchRun({...}); started(); event(assistant(text)); event(result with cost); await ended(outcome);
  lines of feedPath(home, 7, 'r1') parse to kinds ['run','text','run']; start has task_id 7, title, project, task_url, worktree; end has outcome 'ok', cost_usd 0.42, tokens 115 */ });
test('a write that fails never reaches the run', async () => { /* home is a file, not a folder: event() and ended() do not throw */ });
```

In `tests/runner-loop.test.ts`: `test("a run's feed is written beside its log")` — the world's stand-in CLI in work mode; after the step, the task's folder under `logs/` holds a `.feed.jsonl` whose lines include a `run` start with `step: 'claim'`, a `thinking` "Reading the task.", a `tool` "echo hi" and a `run` end with outcome `ok`.

- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/runner-feed.test.ts tests/runner-loop.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement** as the Interfaces say; every file write in a `try` that swallows its error; the feed appended with `appendFileSync` one whole line at a time; the folder made with `mkdirSync({ recursive: true })`.
- [ ] **Step 4: Run them to see them pass**, then `npm run typecheck && npm test && npm run build` → `ℹ fail 0`.
- [ ] **Step 5: Docs and commit** — README "Watching a run" (the Agents window, files beside the logs, secret files hidden); design.md (the feed file).

```bash
git commit -m "feat: the runner writes each run's feed beside its log"
```

### Task 2: The runner writes the task's git state

**Files:**
- Create: `runner/gitView.ts` (from `6afd3db`)
- Modify: `runner/watch.ts` (snapshots)
- Test: `tests/runner-gitview.test.ts` (from `6afd3db`, adapted)
- Docs: `docs/design.md`

**Interfaces:**
- Produces: `interface GitViewFile { path; status: 'M'|'A'|'D'|'R'|'U'; uncommitted: boolean; added: number | null; removed: number | null; binary: boolean; diff: string | null; cut: boolean }`; `interface GitView { at; branch; base; ahead; behind; worktree; commits: { sha; subject; at }[]; files: GitViewFile[]; uncommitted: number; cut: boolean }`; `gitSnapshot(o: { worktree; branch; base; now?; perFile?: number /* 1_000_000 */; total?: number /* 8_000_000 */ }): Promise<GitView>`; `gitPath(home, taskId): string` (`logs/task-<id>/git.json`); `gitJson(view: GitView): string` (pretty, 2 spaces, `\n`). `watchRun` writes `gitJson` aside and renames it into place after a result of `Edit`, `MultiEdit`, `Write`, `NotebookEdit` or `Bash`, at most every `snapshotEveryMs`, and once in `ended`.

- [ ] **Step 1: Write the failing tests** — bring back `6afd3db:tests/runner-gitview.test.ts`; drop the redaction and "fits in bytes" tests; change "a file over 64 KB is cut" to 1 MB; keep plain files only, no textconv, names with spaces/ü/quotes, the locked index, the timing test (now reading `git.json` from the home instead of a client). Add `test('a secret file shows no diff')` (`.env` → `diff: null`, `cut: false`).
- [ ] **Step 2: Run them to see them fail** — `node --disable-warning=ExperimentalWarning --test tests/runner-gitview.test.ts` → FAIL.
- [ ] **Step 3: Implement** — `6afd3db:runner/gitView.ts` without `redact` and `fit`, with the new limits; the watch's snapshot part as in `6afd3db:runner/watch.ts`, writing the file.
- [ ] **Step 4: Run them to see them pass**, then the whole check.
- [ ] **Step 5: Docs and commit** — design.md (the git file).

```bash
git commit -m "feat: the runner writes the task's git state beside its logs"
```

### Task 3: The Swift core reads the runs, their feeds and the git state

**Files:**
- Create: `apps/macos/Sources/PlanDeskCore/AgentFeed.swift`, `AgentRuns.swift`, `GitSnapshot.swift`, `Diff.swift`, `Editor.swift`; fixtures `apps/macos/Tests/PlanDeskCoreTests/Fixtures/feed.jsonl`, `Fixtures/git.json`
- Test: `apps/macos/Tests/PlanDeskCoreTests/AgentsTests.swift`; `tests/runner-feed-file.test.ts` (the fixtures are what the runner writes)

**Interfaces:**
- Consumes: `feedLine`, `gitJson` (Tasks 1–2).
- Produces (Swift, `public`):
  - `struct AgentEntry: Decodable, Equatable, Sendable { seq: Int; at: Date; kind: Kind; data: Fields }` with `enum Kind: String { case run, thinking, text, tool, edit, result, gate }` and `struct Fields` holding every field of every kind as optionals (`text, name, summary, id, file, diff, added, removed, ok, image, passed, cut, phase, step, profile, model, effort, resumed, outcome, detail, durationMS, costUSD, tokens, taskID, title, project, taskURL, worktree, branch, base`).
  - `struct FeedTail { init(url: URL); mutating func read() -> (entries: [AgentEntry], startedOver: Bool) }` — reads from the byte where it stopped, complete lines only; a file that shrank or was replaced (another inode) is read from the start, `startedOver: true`; a line that does not decode is skipped.
  - `struct AgentRun: Identifiable, Equatable, Sendable { id: String /* run id */; taskID: Int; title: String; project: String; step: String; profile: String; model: String?; startedAt: Date; endedAt: Date?; outcome: String?; taskURL: URL?; worktree: String?; feed: URL; var running: Bool }` and `enum AgentRuns { static func list(logs: URL, running: Set<Int>, limit: Int = 50) -> [AgentRun] }` — reads each feed's first and last line only; a run is running when its task is in `running`, it is its task's newest feed, and it has no end; running first, then newest first.
  - `struct GitSnapshot: Decodable, Equatable, Sendable` (the runner's `GitView`), and `GitSnapshot.read(_ url: URL) -> GitSnapshot?`.
  - `func stepLabel(_ key: String) -> String`; `struct DiffRow: Equatable { enum Kind { case add, del, ctx, hunk }; kind; text }` and `func diffRows(_ text: String) -> [DiffRow]` (git's header lines left out).
  - `enum Editor { static let cursor = "com.todesktop.230313mzl4w4u92"; static let vsCode = "com.microsoft.VSCode"; static func choose(installed: (String) -> URL?) -> (name: String, app: URL)? }` — Cursor first.

- [ ] **Step 1: Write the failing tests** — `tests/runner-feed-file.test.ts`: `feedLine` of a fixed list of entries (one per kind, a start with every field, a text with `ü`, quotes and U+2028) and `gitJson` of a fixed `GitView` (a path with a space and `ü`) equal the two fixtures byte for byte. Swift (`AgentsTests.swift`): the fixtures decode (every kind, the start's fields, a file's path); `FeedTail` returns nothing for a half line, the whole line after it is completed, only new lines on the next read, and `startedOver` after the file is replaced; `AgentRuns.list` orders running first then newest, a run without an end whose task is not running is not running, at most `limit`; `diffRows`; `stepLabel`; `Editor.choose` prefers Cursor, falls back to VS Code, nil with neither; `GitSnapshot.read` of a missing file is nil.
- [ ] **Step 2: Run them to see them fail** — `node … tests/runner-feed-file.test.ts` (fixture missing) and `swift build --build-tests` (types missing).
- [ ] **Step 3: Implement**; write the fixtures from the runner's functions, by the test's own output.
- [ ] **Step 4: Run them to see them pass**, then the whole check with Swift.
- [ ] **Step 5: Commit** — `git commit -m "feat: the app reads the runner's feeds and git state"`.

### Task 4: The Agents window

**Files:**
- Create: `apps/macos/Sources/PlanDesk/AgentsModel.swift`, `AgentsWindow.swift`, `AgentsView.swift`
- Modify: `apps/macos/Sources/PlanDesk/AppModel.swift` (`openAgents(task:)`), `MenuContent.swift` (Agents… ⌘⇧A, running rows as buttons), `apps/macos/Sources/PlanDeskCore/MenuSummary.swift` (the running rows keep their task id)
- Test: `apps/macos/Tests/PlanDeskCoreTests/AgentsTests.swift` (the menu rows' task ids)
- Docs: `README.md` (the menu bar app: Agents…), `docs/design.md` (the menu bar app bullet)

**Interfaces:**
- Consumes: Task 3's types.
- Produces: `@MainActor @Observable final class AgentsModel { runs; selected: String?; entries; git; following: Bool; func start(); func stop(); func select(task: Int?) }` reading on `Task` loops (1 s feed, 2 s runs, git when its modification time changes), only between `start()` and `stop()`; `AgentsWindow.show(task: Int?)`; `MenuSummary.runningTasks: [Int]` beside `running`.

- [ ] **Step 1: Write the failing test** — `MenuSummary` gives the running rows' task ids in order.
- [ ] **Step 2: Run it to see it fail** — `swift build --build-tests`.
- [ ] **Step 3: Implement** the model, the window (kept between openings, autosaved frame, `windowWillClose` stops the model) and the view: three columns (`HSplitView`), runs list (running section, recent section), activity (rows by kind, `DisclosureGroup` for outputs and diffs, monospaced selectable text, `ScrollViewReader` following the newest entry, **Jump to latest**), git column (branch, ahead/behind, worktree with Finder / Editor / Terminal buttons, commits, files with their diff); Open in Plan desk from the run's `taskURL`. A worktree that is gone greys the three buttons and says "The task's folder is gone (the task is done)".
- [ ] **Step 4: Run the tests and build** — `swift build && swift test`; then render the view off screen (`ImageRenderer` in a throwaway harness in the job's temporary folder, fed the fixtures) and look at the pictures. Nothing is shown on screen.
- [ ] **Step 5: Docs and commit** — `git commit -m "feat: an Agents window in the menu bar app"`.
