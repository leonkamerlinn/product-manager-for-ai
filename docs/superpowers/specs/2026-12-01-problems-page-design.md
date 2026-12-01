# Problems page: design

## Why

The user asked: "Can you do some warning, errors logging so I can track if anything fails or goes wrong in future in order to improve the app". They chose to read the problems **in the app, on a "Problems" page**. They ruled out reading server logs over SSH and Google Cloud Logging.

What prompted it: on 2026-11-30 the Claude connector got a 503. Nothing on the server could say whether that request ever reached the app.

What exists today:
- **One log line.** `console.error` in the REST error handler (`server/api.ts`) is the only one.
- **Logs lost on deploy.** Docker logs on tv-vm (10 MB × 3 files) are deleted on every deploy, because the container is recreated.
- **Silent failures.** Nothing records:
  - unexpected errors inside Claude's tools: the MCP SDK turns them into an error result, and the server sees nothing;
  - Claude's refused calls;
  - helper (OpenRouter) failures;
  - wrong passwords, lockouts or expired connector tokens;
  - crashes in the browser.

The SQLite database lives in `/var/lib/pm/data` on the VM and survives deploys.

## Goals

1. **Unexpected failures.** Every unexpected failure on the server or in the web app leaves a record the user can read in the app, on desktop or phone, and the record survives deploys.
2. **Handled events.** Events that were handled but point at something wrong are recorded as **warnings**:
   - Claude was refused;
   - the UI was refused;
   - a wrong password or a lockout;
   - the helper is not set up;
   - the connector's refresh token was rejected.
3. **Grouping.** A problem that repeats becomes one row with a count, not a flood.
4. **To a task.** One click turns a problem into a draft issue, so fixing it goes through the normal plan flow.
5. **Did Claude's call arrive?** The page shows when Claude's last call reached the server. For a 503 like the one above, that tells the user whether the failure was upstream.

## Non-goals

- Email, push or chat alerts. The user is in the app daily; a count in the header is enough.
- An access log of every request, metrics or charts.
- Letting Claude read problems through MCP. It keeps the user in control, and problems can carry IP addresses. "Make it a task" covers the need.
- Cloud Logging or shipping logs anywhere else.

## Anti-goals (failure even if it works)

- **No secrets or private content.** A problem must never contain:
  - a password, token or cookie;
  - a request body;
  - uploaded file contents.

  Messages and stacks pass through a redaction step that replaces `Bearer …` values and `sk-…` style API keys with `[redacted]`.
- **Recording never breaks the request.** Any failure while recording is caught and printed to stderr.
- **No noise.** Expected flow events are not problems:
  - 412 "the preview changed";
  - 401 "sign in";
  - access tokens that expired and get refreshed;
  - `wait_for_activity` returning nothing;
  - 404 for a page the browser asked for.
- **No reload loop.** A page that fails on load must not trigger an endless chain of record, live update, reload and fail again.

## Approaches (decided)

| Option | Trade-off | Decision |
|---|---|---|
| **Problems page in the app, stored in SQLite** | Readable anywhere the app is, survives deploys, groups repeats; needs a small UI | **Chosen by the user** |
| Server log, read over SSH | Cheapest; lost on every deploy; needs SSH | Rejected |
| Google Cloud Logging | Search and alerts; changes the shared VM's setup | Rejected |

## What gets recorded

| Source (shown as) | Level | When | Context kept |
|---|---|---|---|
| Server | error | A REST route threw unexpectedly (the 500 path) | method, route path, message, stack |
| Server | warning | A REST call from the UI was refused: 400, 409, 413 (the UI offered something the server rejects) | method, path, code, message |
| Claude | error | An MCP tool threw unexpectedly, or the MCP handler itself failed | tool, project, task id, message, stack |
| Claude | warning | An MCP tool was refused (`DomainError`, including not found) | tool, project, task id, refusal text |
| Helper | error | The OpenRouter call failed (the route's 502) | model, mode, message |
| Helper | warning | The helper is not set up (the route's 503) | message |
| Sign-in | warning | Wrong password at sign-in or at connect, and a lockout (429) | where (sign-in or connect), client key (IP or IPv6 /64) |
| Sign-in | warning | The connector's refresh token or authorization code was rejected | client name and id |
| Browser | error | Uncaught error, unhandled promise rejection, or a React render crash in the web app | message, stack, page (hash), browser (user agent) |
| Server | error | `uncaughtException` / `unhandledRejection` in the server process | message, stack |
| Server | warning | The server started after not shutting down cleanly (crash, out of memory) | when the previous run started |

REST classification rule (builder's call, after the builder check):
- **A refusal** (`DomainError`) is a **warning**, except `not_found` (404) and `conflict` (412), which are not recorded.
- **A body the client sent wrong**, which `express.json` / `express.raw` flag as `entity.too.large` or `entity.parse.failed`, is a **warning**.
- **Anything else is an error**, whatever its status. That includes `sendFile`'s 404 when an attachment's file is missing on disk, which means data loss.
- **App-level handler.** Body parsing runs in `server/app.ts`, before the `/api` router's error middleware. So an app-level error handler records those errors too, for `/api` and `/mcp`.

Not recorded:
- REST `not_found` and `conflict` refusals;
- 401 from the owner check;
- access tokens that failed verification as problems (clients refresh them; only the "last refused call" stamp notes them);
- browser errors whose source is another origin ("Script error.");
- browser rejections that are a failed API call (`ApiError`: the server answered and has already recorded anything that matters), and network failures (`TypeError` from `fetch`: offline, or a deploy in progress).

  Recording those would count each refusal twice and put a red count in the header after every deploy. This PR does not touch the existing unguarded promise chains in the UI.

## Grouping and lifecycle

- **Fingerprint:** source + level + where (route path or tool name) + message with every run of digits replaced by `#`. So "task 12" and "task 14" group together.
- **One row per fingerprint:**
  - level, source, title (the message's first line, ≤ 200 characters), where;
  - detail: the latest occurrence's stack and context, ≤ 16 KB;
  - count, first seen, last seen;
  - resolved at, "came back", task id.
- **Repeat:** count + 1, last seen = now, detail = the latest. If the group was resolved, it reopens and is flagged **came back**.
- **Retention:**
  - resolved groups unseen for 30 days are deleted;
  - at most 500 groups: the oldest resolved go first, then the oldest warnings.

  Pruning runs at start-up and whenever a new group is created.
- **Live updates** (builder's call, after the builder check):
  - Problem events get their own type on `/api/events`: `{ type: 'problems' }`.
  - Only the header count and the Problems page react to them. The task pages ignore them, so a refused call on a task page can't reload that page into the same refusal again.
  - Only a **new** group or a group that **came back** notifies, at most once every 5 seconds. A repeat of an open group only updates its row; the page shows the new count on its next load. So a Problems page that fails on load can't loop.
  - Claude's call time updates without notifying, so the UI doesn't reload on every Claude call.
- **Browser reports:**
  - at most 20 a minute server-wide, each ≤ 16 KB;
  - owner-only in public mode, like the rest of `/api`.

## Claude connection line

There are two stamps, each one upsert in a key/value table, with no history. This is the builder's call, after the builder check.

- **Last accepted call.** Written in `server/mcp.ts` once the request is through the bearer check (in local mode there is no check). It stores the time, the JSON-RPC method or tool name, and the project when the arguments have one.
- **Last refused call.** Written in `server/app.ts` when a `POST /mcp` carries an `Authorization: Bearer` header and the token fails verification. Requests without a bearer header (scanners) are ignored.

The page shows: "Claude's last call reached the server 2 min ago (wait_for_activity, trading-algorithms)".

When the refused stamp is newer than the accepted one, it adds: "Its last attempt, 1 min ago, was refused because the sign-in had expired. Reconnect with /mcp in that session." That way a stuck connector doesn't look like an upstream failure.

It also shows "Server running since 09:14".

## Clean shutdown marker

The production entry (`server/index.ts`) does four things; tests don't:
1. At start, it records a warning if the marker says the last run didn't stop cleanly.
2. It sets the marker.
3. On SIGTERM or SIGINT it clears the marker. `docker stop`, which every deploy runs, sends SIGTERM.
4. It installs handlers for `uncaughtException` and `unhandledRejection` that record the error and then exit with code 1. Docker's `--restart unless-stopped` brings the app back up.

## UI

- **Header.** A "Problems" link sits next to the projects. It carries a red count of **open errors**. Warnings don't count, so Claude's refusals don't cause alarm.
- **Page `#/problems`:**
  - **Status line:** Claude's last call and the server start time.
  - **Filter chips:** Open (default: errors first, then warnings, newest first) · Errors · Warnings · Resolved.
  - **Rows:**
    - a level badge, the title, the source and where;
    - "×12";
    - last seen as a relative time;
    - a **Came back** badge;
    - a link to the task, if one was made.
  - **Expanding a row** shows:
    - first seen and last seen;
    - the detail (stack and context) in a scrollable monospace block;
    - **Resolve** (or **Reopen**);
    - **Make it a task**.
  - **Resolve all**, for the current filter, asks for confirmation first.
  - **Empty state:** "Nothing has gone wrong."
- **Make it a task:**
  1. Pick a project. It defaults to the last project used.
  2. The server creates a **draft issue**, tagged `bug`:
     - title "Problem: <title>" (cut to fit);
     - a body with the source, where, count, first seen and last seen, and the detail in a code block.
  3. The problem stores the task id, and the user lands on the draft to edit it and send it.
  4. Nothing reaches Claude until the user sends the draft.
- **The browser:**
  - `window` listeners for `error` and `unhandledrejection`;
  - an error boundary around the page that shows "Something broke on this page. It's on the Problems page. Reload" with a Reload button.

  Both report through `POST /api/problems/report`.
- **Width.** Works at 390 px (iPhone), like the rest of the app.

## Where it lives

- **`server/problems.ts`** (new): the store.
  - record (with redaction, caps, grouping and pruning);
  - list by filter, get, resolve, reopen, resolve all, link task;
  - Claude's last call, server start;
  - a throttled change notifier.
- **`server/db.ts`:** tables `problems` and `app_meta` (key/value). Both use `CREATE TABLE IF NOT EXISTS`, so no migration.
- **Hooks:**
  - `server/api.ts`: the error middleware, refusals and helper failures;
  - `server/mcp.ts`: tool refusals and errors, handler failures, the last call;
  - `server/auth.ts`: wrong passwords, lockouts and rejected grants;
  - `server/app.ts`: wiring;
  - `server/index.ts`: process handlers and the shutdown marker.
- **REST:**
  - `GET /api/problems?filter=`
  - `GET /api/problems/summary`: open error count, Claude's last call, server start
  - `POST /api/problems/:id/resolve`
  - `POST /api/problems/:id/reopen`
  - `POST /api/problems/resolve-all {filter}`
  - `POST /api/problems/:id/task {project}`
  - `POST /api/problems/report`
- **Web:**
  - `web/src/pages/Problems.tsx` (new);
  - `web/src/App.tsx`: the route and the header link;
  - `web/src/api.ts`;
  - `web/src/main.tsx`: the listeners and the error boundary;
  - `web/src/styles.css`.
- **Docs:** a "Problems page" section in `README.md`, and a note in `docs/design.md`.

## Delivery

One PR, the same way as before:
1. A plan, executed inline with TDD.
2. A fresh opus review of the whole branch.
3. Open the PR, merge when CI is green, notify the user.

Running Claude sessions need nothing new. No MCP tool changes, and `INSTRUCTIONS` doesn't change.

## Left to the builder

- Exact copy for rows, empty states and buttons, within the tone above.
- How the summary refreshes. It rides the existing live updates.
- The column types and indexes.
