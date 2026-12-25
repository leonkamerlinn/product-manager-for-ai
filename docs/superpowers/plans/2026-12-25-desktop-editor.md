# Desktop editor (Release 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (the owner asked for it to be built through to the end in one session). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Mac app where the owner chats with agents, reads and accepts plans, sees and fixes the code, and runs it.

**Architecture:** The runner gains chats (one long-lived `claude` process each, in its own worktree) and a local HTTP API on a Unix socket. A new Electron app in `apps/desktop` talks to the Plan desk server with the owner's cookie, to the runner over that socket, and does files, search, terminals, preview and the owner's git buttons itself. The middle column of a task is the web app's own task page.

**Tech Stack:** Node 24 (TypeScript run directly), Electron 45, React 19, Monaco 0.58, xterm 6, node-pty 1.1, ripgrep, electron-vite 6, Playwright (its Electron driver) for the app's tests.

**Spec:** `docs/superpowers/specs/2026-12-25-desktop-editor-design.md`; the look: `docs/superpowers/specs/2026-12-25-desktop-editor-mockup.html`.

## Global Constraints

- The runner's local API has no call that accepts a plan, pushes, opens a pull request or merges.
- No agent merges or pushes to main. `guard.ts` applies to a chat as to a task.
- `apps/desktop` has its own `package.json`; nothing of it reaches the root's install, image or deploy.
- The web app behaves as before for the owner.
- The CLI's two-way message format lives in one file, `runner/chat/protocol.ts`.
- `erasableSyntaxOnly`, `.ts` import extensions, sentences for the owner in plain English. No new root dependencies.
- A secret file's contents are never written to a feed (`secretFiles.ts`).
- Quiet chat process ends after 5 minutes. Under 5 GB free, a new chat asks first.
- The live runner is not restarted, `main` is not touched, and `apps/macos` stays until the owner says otherwise.

## Review Focus

1. A message sent while the agent is still answering: it is held and sent when the turn ends, never lost, never mixed into a question's answer. (Task 3)
2. The runner stops or crashes in the middle of an answer: the chat reads as stopped and its next message goes on in the same session. (Task 3)
3. Undo or discard with new, deleted, renamed and git-ignored files: new files go, deleted ones return, ignored ones (`.env`, `node_modules`) are left alone. (Task 2)
4. A file open in the editor that the agent changed meanwhile: saving writes nothing and shows both. (Task 7)
5. A path that leaves the folder through `..` or a symbolic link: refused for reading and for writing. (Task 7)

---

### Task 1: Repository settings and a chat's worktree

**Files:** Modify `runner/config.ts`, `runner/settings.ts`, `runner/worktree.ts`; tests in `tests/runner-config.test.ts`, `tests/runner-settings.test.ts`, `tests/runner-worktree.test.ts`.

**Produces:**
- `RepoConfig` gains `setup_command?: string; dev_command?: string; copy_files?: string[]`. A `copy_files` entry is a relative path with no `..` part, 50 at most.
- `chatWorktreePath(home: string, project: string, chatId: number): string` → `worktrees/<project>/chat-<id>`
- `ensureChatWorktree(o: { home; project; repoPath; chatId: number; title: string; branch: string | null }): Promise<{ path: string; branch: string; base: string; created: boolean }>`; branch `pm/chat-<id>-<slug>`, from the default branch after a fetch, no upstream.
- `removeChatWorktree(o: { home; project; repoPath; chatId }): Promise<void>` (forced: the caller took a snapshot first; the branch stays).
- `copyInto(o: { from: string; to: string; files: string[] }): string[]`: copies those that exist and resolve inside `from`; gives the ones it copied.

- [ ] Tests: the three settings are read, set, cleared and refused (`copy_files: ['../x']`, `['/etc/passwd']`); a chat's worktree is made from the remote's newest commit, a second call gives the same folder, `worktreeTaskIds` does not list it; a link out of the repository is not copied.
- [ ] Implement, run `node --test tests/runner-{config,settings,worktree}.test.ts`, commit.

### Task 2: Snapshots, undo, keep and discard

**Files:** Create `runner/chat/snapshot.ts`; test `tests/runner-chat-snapshot.test.ts`.

**Produces:**
- `takeSnapshot(worktree: string, ref: string): Promise<string>`: the commit; through a temporary index, so HEAD, the branch and the real index do not move.
- `restoreSnapshot(worktree: string, commit: string): Promise<void>`: files as they were; ignored files untouched.
- `keepFiles(worktree: string, paths: string[], message: string): Promise<string>`: the commit on the branch, only those paths, hooks off, the owner's own git identity.
- `discardFiles(worktree: string, paths: string[]): Promise<void>`: back to HEAD.
- `changedPaths(worktree: string): Promise<string[]>`: not committed, untracked included. Keep and discard refuse a path that is not among them.

Approach: copy the real index to a temporary file, `git add -A` with `GIT_INDEX_FILE`, `write-tree`, `commit-tree`; restore with `read-tree --reset -u <tree>` on that same temporary index, so exactly the files git knows are replaced or removed.

- [ ] Tests: Review Focus 3; a staged file stays staged; keep commits one of two files; discard of a new file, a deleted file and a changed one; a path outside the changes is refused.
- [ ] Implement, test, commit.

### Task 3: Chats

**Files:** Create `runner/chat/protocol.ts` (arguments, lines out, lines in), `runner/chat/store.ts` (chat.json, feed.jsonl, images), `runner/chat/chats.ts` (what a chat does); modify `runner/children.ts` (a record's file name), `runner/feed.ts` (new kinds); create `tests/support/fake-chat.ts`; tests `tests/runner-chat-protocol.test.ts`, `tests/runner-chats.test.ts`.

**Produces:**
```ts
type ChatState = 'starting' | 'working' | 'asking' | 'idle' | 'stopped' | 'failed' | 'limit';
interface Chat {
  id: number; project: string; title: string;
  account: string; model: string | null; effort: string | null;
  state: ChatState; detail: string; limited_until: string | null;
  worktree: string | null; branch: string | null; base: string | null;
  session_id: string; session_started: boolean;
  checkpoints: { n: number; seq: number; commit: string }[];
  queued: string | null;            // a message held until the turn ends
  created_at: string; updated_at: string;
}
interface ChatQuestion { id: string; tool: string; input: Record<string, unknown> }
interface ChatView { chat: Chat; question: ChatQuestion | null; writing: { kind: 'text' | 'thinking'; text: string } | null; feed: FeedEntry[]; told: string }
interface Image { media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string }
interface Chats {
  start(): Promise<void>; stop(): Promise<void>;
  list(): Chat[]; view(id: number): ChatView;
  create(o: { project: string; text: string; images?: Image[]; account?: string; model?: string | null; effort?: string | null }): Chat;
  send(id: number, o: { text: string; images?: Image[]; now?: boolean; account?: string; model?: string | null; effort?: string | null }): Chat;
  halt(id: number): void;
  answer(id: number, o: { question: string; allow: boolean; message?: string; answers?: Record<string, string> }): void;
  undo(id: number, n: number): Promise<void>;
  keep(id: number, paths: string[] | null): Promise<void>; discard(id: number, paths: string[] | null): Promise<void>;
  close(id: number): Promise<void>;
}
createChats(deps: { home; config: () => RunnerConfig; limits: Limits; onEvent: (e: ChatEvent) => void; env?: Record<string,string>; quietMs?: number; interruptMs?: number; now?; log? }): Chats
interface Limits { until(profile: string): number; note(profile: string, until: number): void }
type ChatEvent = { type: 'chat'; id: number } | { type: 'entry'; id: number; entry: FeedEntry } | { type: 'delta'; id: number; kind: 'text' | 'thinking'; text: string }
```
- New feed kinds: `you` `{ text, images: string[], n }`, `ask` `{ tool, summary, allowed, message }`, `note` `{ text }`, `turn` `{ outcome: 'ok' | 'stopped' | 'failed' | 'limit', detail, duration_ms, cost_usd }`.
- Tool servers: `allowedServersOf(driver) ?? [driver.mcp_server]`.
- Undo, keep, discard and close are refused while the agent works.
- Another account means another session: the CLI keeps sessions by account. The new one is told that the files hold the work so far, and gets the owner's earlier messages.

- [ ] Tests on recorded lines for the protocol; through the stand-in: two turns in one process, a question allowed and refused, a held message, stop, undo then a message that says so, keep, discard, quiet end and resume, a runner restart in the middle, a usage limit shared with tasks, a CLI that does not answer `initialize`, a push to main refused by the guard's settings.
- [ ] Implement, test, commit.

### Task 4: Stopping a run, and the local API

**Files:** Modify `runner/loop.ts`, `runner/index.ts`; create `runner/local/server.ts`; tests `tests/runner-local.test.ts`, `tests/runner-loop.test.ts`.

**Produces:** `Runner` gains `stopRun(taskId: number): boolean`, `startRun(taskId: number): Promise<void>`, `config(): RunnerConfig`, `limits: Limits`. Owner stops are kept in `stopped.json` (task id → step key), so a restart does not undo them.

`startLocalApi(o: { home; runner: Runner; chats: Chats; subscribe }): Promise<{ path: string; publish(e): void; close(): Promise<void> }>`:

| Call | Answer |
|---|---|
| `GET /state` | `{ runner: RunnerStatus, chats: Chat[], stopped: number[] }` |
| `GET /events` | stream of `{type:'state'}` and `ChatEvent` |
| `GET /chats/:id` | `ChatView` |
| `POST /chats`, `/chats/:id/messages`, `/stop`, `/answer`, `/undo`, `/keep`, `/discard`, `/close` | the chat |
| `GET /chats/:id/images/:name` | the picture |
| `POST /runs/:task/stop`, `/start`, `POST /sync` | `{ ok: true }` |
| `GET /settings`, `PATCH /settings` | as `config` prints it; the changes, through `settings.ts` |

Anything else is 404 with `{ error, message }`. Mode 0600. A socket a live runner answers on is an error; a dead one is replaced.

- [ ] Tests: the mode; a dead socket is replaced, a live one is not; unknown calls, and `accept`, `push`, `merge`, `pr` in particular, are 404; a chat over the socket with its events; a stopped run is no attempt, is not started again after a restart, and goes on after `start`.
- [ ] Implement, run every runner test and the typecheck, commit.

### Task 5: The web app lends its pages

**Files:** Create `web/src/nav.ts` (`go`, `href`, `lastProject`, `rememberProject`, `setGo(fn)`); modify `web/src/App.tsx`, the files that import them from it, and `web/src/api.ts` (`onSignedOut(fn)`; the default stays the jump to `/login`).

- [ ] Existing tests, typecheck and `npm run build` pass; the web app's task page looked at in a browser. Commit.

### Task 6: The app's shell and sign-in

**Files:** Create `apps/desktop/{package.json,electron.vite.config.ts,tsconfig.json}`, `src/shared/bridge.ts`, `src/preload/index.ts`, `src/main/{index,window,plandesk,runner,ipc}.ts`, `src/renderer/{index.html,main.tsx,App.tsx,styles.css}`; tests `apps/desktop/tests/plandesk.test.ts`.

**Produces:** `forward(request, { server, fetch }): Promise<Response>` for `app://plandesk/api/*`: only `/api/`, no Origin, Referer or Cookie from the page, no `set-cookie` back, a 401 calls `onSignedOut`. `RunnerLink` with `call(method, path, body)`, `events(fn)`, `command(args)` for the runner's own commands. The bridge is `window.desk`, with named calls only.

- [ ] Tests: `forward` drops the headers above, refuses paths outside `/api/`, passes bodies and streams. Implement. Commit.

### Task 7: Files, search, changes and the owner's buttons

**Files:** Create `apps/desktop/src/main/{folders,files,search,git}.ts`; tests beside them in `apps/desktop/tests/`.

**Produces:** a folder is named by the page as `{ chat: id } | { task: id, project } | { project }` and resolved in the main process, never sent as a path.
`list(root, dir)`, `read(root, path) → { text, stamp } | { binary: true } | { tooLarge: true }`, `write(root, path, text, stamp) → { ok: true, stamp } | { ok: false, now: string }`, `find(root, query)`, `search(root, query, opts)`, `changes(root, base) → GitView`, `pair(root, base, path) → { before, after }`, `openPullRequest(...)`, `pullRequestOf(...)`, `mergeIntoMain(...)`.

- [ ] Tests: Review Focus 4 and 5; a merge refused on a dirty checkout, on another branch and on a conflict (nothing left half done). Implement. Commit.

### Task 8: The window

**Files:** Create `src/renderer/` parts: `Sidebar`, `ChatPane`, `Composer`, `Feed`, `AskCard`, `TaskPane` (the web's `TaskDetailPage` and `TaskForm`, styled by tokens), `NewChat`, `Changes`, `CodePane`, `DiffView`, `Editor`, `QuickOpen`, `SearchPane`, `TerminalPane`, `PreviewPane`, `state.ts`; main `terminals.ts`, `preview.ts`.

The look is the mockup's: its colours and type, yellow only for what waits for the owner, the dashed blue rule for work not kept yet. The fonts ship with the app.

- [ ] Build, look at every screen in light and dark against the mockup, commit in parts (chat and changes; code; terminal and preview).

### Task 9: Menu bar, settings, bundle

**Files:** Create `src/main/{tray,notify}.ts`, `src/renderer/{Settings,NewProject}.tsx`, `apps/desktop/scripts/bundle.sh`, a `desktop` job in `.github/workflows/deploy.yml` that `deploy` does not need; `README.md`.

Everything in the Swift app's menu: status, who works on what, pause, sign-in and its notification, Add repository, New project, Settings, tasks at once, start at login, past runs, quit. Fuses: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `EnableCookieEncryption` on, `OnlyLoadAppFromAsar` on.

- [ ] Bundle on this Mac, start it beside the old app, commit.

### Task 10: The whole of it, checked

- [ ] Playwright drives the real app against a local Plan desk with a sign-in and the stand-in CLI: sign in, accept a plan, chat, answer a question, keep, edit and save, search, terminal, preview.
- [ ] One chat with the real `claude2` account on a scratch repository.
- [ ] An independent review of the branch; its findings put right.
- [ ] The owner's own list, and the two questions that are theirs: merge to `main`, restart the runner.
