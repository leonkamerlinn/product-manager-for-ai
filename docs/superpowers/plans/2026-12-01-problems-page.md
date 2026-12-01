# Problems Page: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Errors and warnings from the server, Claude's tools, the helper, sign-in and the browser are stored in SQLite and shown on an in-app Problems page. Repeats are grouped, a header count shows open errors, and one click turns a problem into a draft issue.

**Architecture:**
- **The store.** A new `server/problems.ts` owns everything about problems: recording (with redaction, caps, grouping, pruning and throttled notifications), queries, the stamp for Claude's last call, and the clean-shutdown marker.
- **The hooks** call only `problems.record(...)`, which never throws: the REST error handling, MCP, auth, the helper route, the app-level error handler and the process handlers in `index.ts`.
- **The UI** listens to its own `problems` event type, so task pages never reload because a problem was recorded.

**Tech Stack:** Node 24 (TypeScript run directly), `node:sqlite`, Express 5, `@modelcontextprotocol/sdk`, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-01-problems-page-design.md`

## Global Constraints

- **Levels and sources.** Levels: `error`, `warning`. Sources, shown as: `server` "Server", `claude` "Claude", `helper` "Helper", `sign-in` "Sign-in", `browser` "Browser".
- **Fingerprint:** `source|level|where|first line of the message with /\d+/g → '#'`.
- **Limits:**
  - title is the first line of the message, at most 200 characters;
  - detail is at most 16 KB (16384 characters);
  - resolved groups unseen for 30 days are deleted;
  - at most 500 groups: the oldest resolved go first, then the oldest warnings, then the oldest errors.
- **Redaction:** `Bearer <token>` becomes `Bearer [redacted]`, and `sk-…` keys (`/\bsk-[A-Za-z0-9_-]{8,}/`) become `[redacted]`. It applies to the message, the stack and every context value.
- **Notifications.** Only a new group or a group that came back emits `'problems'`, at most once every 5000 ms (trailing emit). Stamping Claude's calls never emits.
- **Browser reports:** at most 20 per 60 s server-wide; the body is limited to 16 KB.
- **REST classification:**

  | What happens | Recorded as |
  |---|---|
  | `DomainError` `not_found` or `conflict` | not recorded |
  | Any other `DomainError` | warning |
  | `entity.too.large` or `entity.parse.failed` | warning |
  | Anything else | error (including `sendFile`'s 404) |

- **Never stored:** request bodies, passwords, cookies or tokens.
- No new MCP tools, `INSTRUCTIONS` unchanged, and no migration (`CREATE TABLE IF NOT EXISTS`).

## Review Focus

1. **A page whose load is refused or fails** must not reload forever. Problems are their own event type, and a repeat of an open group doesn't notify. Tested in Tasks 1 and 2.
2. **A wrong password at `/login`** must not put the password into any problem row. Tested in Task 2 (auth).
3. **Recording that fails**, for example on a closed database, must not change the response the user or Claude gets. Tested in Task 1.
4. **A browser stuck in an error loop** must not flood the table: the rate limit, plus grouping. Tested in Task 2.
5. **"Make it a task" with a long title**, a missing project, or a problem that already has a task. The title is cut to fit, a missing project is refused, and a second click links the new task. Tested in Task 2.

---

### Task 1: The store

**Files:**
- Create: `server/problems.ts`, `tests/problems.test.ts`
- Modify: `server/db.ts`, adding two tables:
  - `problems`: `id`, `fingerprint UNIQUE`, `level`, `source`, `title`, `where_` (`where` is a keyword), `detail`, `count`, `first_at`, `last_at`, `resolved_at`, `came_back`, `task_id REFERENCES tasks ON DELETE SET NULL`;
  - `app_meta`: `key PK`, `value`.

**Interfaces (produces):**

```ts
export type ProblemLevel = 'error' | 'warning';
export type ProblemSource = 'server' | 'claude' | 'helper' | 'sign-in' | 'browser';
export type ProblemFilter = 'open' | 'errors' | 'warnings' | 'resolved';
export interface ProblemInput { level: ProblemLevel; source: ProblemSource; where?: string; message: string; stack?: string; context?: Record<string, string | number | null | undefined> }
export interface Problem { id: number; level: ProblemLevel; source: ProblemSource; title: string; where: string; detail: string; count: number; first_at: string; last_at: string; resolved_at: string | null; came_back: boolean; task_id: number | null }
export interface ProblemSummary { open_errors: number; open_warnings: number; claude_last_call: { at: string; what: string; project: string | null } | null; claude_last_refused: { at: string } | null; server_started_at: string }
export function redact(s: string): string
export function createProblems(db: DatabaseSync, opts?: { now?: () => number; notifyEveryMs?: number }): Problems
// Problems:
//   record(p): void (never throws; logs to stderr)
//   list(filter): Problem[]  (open: errors first, then last_at desc)
//   get(id): Problem         (DomainError not_found)
//   resolve(id), reopen(id): Problem
//   resolveAll(filter): number
//   linkTask(id, taskId): void
//   noteClaudeCall(what, project?), noteRefusedCall(): void
//   summary(): ProblemSummary
//   markRunning(): void   (records the unclean-stop warning if the marker is set, then sets it)
//   markStopped(): void
//   events: EventEmitter ('problems')
```

`detail` is plain text: one `key: value` line per context entry, then a blank line and the stack.

- [ ] **Failing tests** in `tests/problems.test.ts`:
  - `repeats group into one row with a count; numbers in the message don't split a group`
  - `a resolved problem that happens again reopens and is flagged came back`
  - `secrets are redacted and long messages and details are capped`
  - `resolved problems unseen for 30 days are pruned; at most 500 groups are kept, resolved and warnings first`
  - `only new or returning problems notify, at most once every 5 seconds` (inject `now`)
  - `recording never throws, even on a closed database`
  - `filters, resolve, reopen and resolve all`
  - `claude's calls are stamped without notifying; the summary counts open errors and warnings`
  - `an unclean previous run is reported once, a clean one is not`
- [ ] Run `npm test`. Expected: the new tests fail (no module).
- [ ] Implement `server/problems.ts` and the tables.
- [ ] Run `npm test`. Expected: all pass.
- [ ] Commit `feat(problems): store for errors and warnings`.

### Task 2: Recording everywhere, and the REST routes

**Files:**
- Modify:
  - `server/app.ts`: create the store; attach it as `server.problems` (the return type becomes `Server & { problems: Problems }`); add an app-level error handler after every route (it records, then answers 400/413/500 as JSON); stamp a refused bearer before `requireBearer`;
  - `server/api.ts`: `apiRouter(domain, helper, problems)` with the classification in the error middleware; the helper route records 502 as an error and 503 as a warning; problem routes; SSE forwards `problems` events as `{"type":"problems"}`;
  - `server/mcp.ts`: `createMcpServer(domain, problems?)` and `mcpHandler(domain, problems)`. `fail(e, tool, args)` records refusals (warning) and unexpected errors (error, then the same `isError` result the SDK would give, `Error: <message>`). The handler stamps `noteClaudeCall` and catches its own failures;
  - `server/auth.ts`: `createAuth({..., problems?})` records:
    - a wrong password (`where: 'sign-in'` or `'connect'`, with the client key);
    - a lockout;
    - a rejected authorization code or refresh token (client id);
  - `server/index.ts`: `markRunning()` at start, `markStopped()` on SIGTERM/SIGINT, and handlers for `uncaughtException` / `unhandledRejection` that record the error and then call `process.exit(1)`.
- Test: `tests/problems-flow.test.ts` (new, local mode) and `tests/auth.test.ts` (public mode).

**REST:**

| Route | Returns |
|---|---|
| `GET /api/problems?filter=open\|errors\|warnings\|resolved` | `Problem[]` |
| `GET /api/problems/summary` | `ProblemSummary` |
| `POST /api/problems/:id/resolve` | `Problem` |
| `POST /api/problems/:id/reopen` | `Problem` |
| `POST /api/problems/resolve-all {filter}` | `{resolved: n}` |
| `POST /api/problems/:id/task {project}` | `{task_id}` |
| `POST /api/problems/report {message, stack?, page?}` | 204; 429 when rate-limited |

`POST /api/problems/:id/task` creates a draft issue (not released, tagged `bug`) titled `Problem: <title>`. The body holds the source, where, count, first seen and last seen, and the detail in a fenced block. It then links the task. The report route records a `browser` error with the context `page` and `browser` (the user agent).

- [ ] **Failing tests** in `tests/problems-flow.test.ts`:
  - `an attachment missing on disk is recorded as an error; refusals are warnings; 404, 412 and bad JSON are classified`
  - `claude's refused and failing tool calls are recorded, and its last call is stamped` (a failing tool: `createMcpServer` over `InMemoryTransport` with a domain whose `claudeListTasks` throws)
  - `helper failures: a failed call is an error, a missing key is a warning`
  - `browser reports are recorded with the page and browser, capped, and rate limited`
  - `list, resolve, reopen and resolve all over REST`
  - `make it a task files a private draft tagged bug and links it`
  - `the live stream sends problems as their own event type`
- [ ] **Failing test** in `tests/auth.test.ts`: `wrong passwords, lockouts, a bad refresh token and a refused bearer are recorded, and no password is stored`.
- [ ] Run `npm test`. Expected: the new tests fail.
- [ ] Implement.
- [ ] Run `npm test` and `npm run typecheck`. Expected: all pass.
- [ ] Commit `feat(problems): record errors and warnings from the server, Claude, the helper and sign-in`.

### Task 3: UI

**Files:**
- Create: `web/src/pages/Problems.tsx`, `web/src/report.ts`
- Modify: `web/src/api.ts`, `web/src/App.tsx`, `web/src/main.tsx`, `web/src/styles.css`

**Changes:**
- **`api.ts`:**
  - `useLive(onChange, kind: 'tasks' | 'problems' = 'tasks')`. Messages with `type === 'problems'` reach only `'problems'` listeners; everything else reaches `'tasks'` listeners; a reconnect reaches both.
  - `useLoad(load, deps, kind = 'tasks')`.
  - Problem API calls.
- **`report.ts`:**
  - `reportProblem({message, stack, page})`, which is fire-and-forget and never throws;
  - `installReporters()`:
    - a `window` `error` listener that skips "Script error." and events with a foreign `filename`;
    - an `unhandledrejection` listener that skips `ApiError` and `TypeError` from a failed `fetch`.
- **`main.tsx`:** an `ErrorBoundary` class around `<App/>` that reports and shows "Something broke on this page. It's on the Problems page." with a Reload button.
- **`App.tsx`:**
  - the route `#/problems`;
  - the header link "Problems", with a red count of `open_errors`, using `useLoad(summary, [], 'problems')`.
- **`Problems.tsx`:**
  - the status line: Claude's last call, the refused-call note when newer, and the server start;
  - filter chips;
  - rows built on `<details>`: level badge, title, source and where, ×count, last seen, Came back, task link;
  - the detail in a `<pre>`;
  - Resolve / Reopen;
  - Make it a task: a project `<select>` that defaults to the last project used, then go to the new task;
  - Resolve all (with confirm);
  - the empty state "Nothing has gone wrong.";
  - the summary refreshes every 30 s while the page is open.
- **Styles:** for light and dark, and at 390 px.

- [ ] Run `npm run typecheck`, `npm test` and `npm run build`. Expected: clean.
- [ ] Check in the browser at desktop width and at 390 px:
  - a problem shows up, with the header count;
  - expand it, resolve and reopen it;
  - make it a task, and land on the draft;
  - a browser crash is reported and the boundary shows;
  - a task page doesn't reload when a problem is recorded.
- [ ] Commit `feat(ui): Problems page`.

### Task 4: Docs

- [ ] **`README.md`:** a "Problems page" section covering:
  - what is recorded;
  - the header count;
  - Resolve and Came back;
  - Make it a task;
  - the Claude status line and how to read a 503;
  - what is never stored.
- [ ] **`docs/design.md`:** a short "Problems" section covering the store, the hooks and the event type.
- [ ] Commit `docs: Problems page`.
