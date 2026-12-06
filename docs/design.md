# Design notes

## One source of truth

All state changes live in `server/domain/tasks.ts`. The REST API (browser) and the MCP server (Claude Code) both call it, so a rule can't be enforced on one side and skipped on the other. Everything Claude reads is rendered by `server/domain/render.ts`. The UI previews call the same functions, so "what you see" and "what Claude gets" are the same bytes.

## State machine

```
(claude: create_task) ──▶ draft, marked by Claude
(claude: create_task + test_steps) ──▶ needs_review, marked by Claude, tagged qa
draft ──(you: send to Claude)──▶ draft·queued ──(claude: claim_task)──▶ planning
planning ──(claude: submit_plan)──▶ waiting_for_me
waiting_for_me ──(you: request changes)──▶ planning
waiting_for_me ──(you: accept, all questions answered)──▶ plan_accepted
plan_accepted ──(claude: start_implementation)──▶ in_progress
in_progress ──(claude: submit_plan, a change)──▶ waiting_for_me
in_progress ──(claude: submit_for_review)──▶ needs_review
in_progress ──(claude: submit_for_review, you allowed it, no test steps, no unsent comment)──▶ done
needs_review ──(you: mark done)──▶ done
needs_review ──(claude: finish_check ok, after your check_done)──▶ done
needs_review ──(you: request changes / send test results)──▶ planning
any status but done ──(you: close)──▶ closed
done ──(you: reopen)──▶ needs_review
closed ──(you: reopen)──▶ the status it had when closed
```

## Guards

- **Drafts Claude filed:** `create_task` files a draft (recorded in `tasks_by_claude`) that waits for you to send it. Claude can list and read the drafts it filed, so it doesn't file one twice; it never sees your own unsent drafts. The row goes with the task (`ON DELETE CASCADE`), so a task id SQLite reuses never inherits it.
- **Visibility:** Claude sees a task once the user has sent it (`released` stays 1 after a claim) or if Claude filed it. So the user's own drafts stay hidden, even after the user closes one.
- **Closed:** every Claude action that does work (`claim_task`, `submit_plan`, `start_implementation`, `report_progress`, `submit_for_review`) refuses a closed task. The refusal says the user closed it, gives the reason, and tells Claude to stop. The reason is stored in `task_closed`, not as a message, so a closed task never shows "Claude hasn't read your reply".
- **Reopening** (`reopenTask`, `POST /api/tasks/:id/reopen`): `closeTask` keeps the status the task had in `task_closed_from`, and reopening restores it, deletes the `task_closed` row and, for `waiting_for_me`, sets the newest revision back to `open` (closing superseded it). A task closed before that table existed has no row; its status then comes from its newest revision: none is `draft`, superseded is `waiting_for_me`, accepted is `plan_accepted` (or `planning` when the user asked for changes at review after accepting it), changes requested is `planning`. A done task goes to `needs_review`, which reuses the review flow instead of adding a message kind, and its `task_auto_done` row is deleted so a later `submit_for_review` doesn't mark it done unasked. A check request the user hadn't waited for (they marked the task done before Claude answered) is recorded in `check_dropped` and no longer counts as pending: the task is on the user's list, and `finish_check` can't mark it done again. `task_reopened` holds the last reopening; Claude's view of the task says so while the task is open.
- **Test rounds:** `create_task` and `submit_for_review` can add a round of `test_steps`. Only the latest round is current, and only while the task is `needs_review` and the round hasn't been sent. Results (`test_results`) and screenshots (`reply_images`) can change only on the current round. Sending results (`review_changes`) sets `sent_message_id` on every step of the round and on every screenshot it carries, which freezes them. With nothing failed or skipped and no comment, the send is refused ("Everything passed…"), so an all-green result never sends a task back to planning.
- **Screenshots** on steps and comments use the same checks as task images (type, size, empty). There are at most 10 per step or comment, and Claude sees a screenshot only after it has been sent. Messages name them `file.png (image <id>)`, since file names repeat. `get_task` inlines the newest message's screenshots first, then the task's images, then older screenshots.
- **Messages while Claude works** (`note`): in `planning`, `plan_accepted` and `in_progress`, the user's comments go out as a `note` message, and the status stays the same. Claude must read it before it moves on:
  - `submit_plan` and `submit_for_review` refuse while a message is unread;
  - `report_progress` returns unread messages verbatim and marks them read;
  - the `start_implementation` brief includes the notes sent after acceptance;
  - an `in_progress` task with an unread message ranks first in `wait_for_activity`.
- **Ask Claude to check** (`check`, `check_done`): in `needs_review`, the user's results, screenshots and comments go to Claude without changing the status. Sending freezes them like `review_changes`, so Claude can see the screenshots.
  - A check is refused while a step is marked failed (that is Send results), while any step of the round is unmarked (sending freezes the whole round), with no steps and no comment, or while the previous check is unanswered.
  - A task Claude is checking doesn't count in "needs you"; it shows as "Claude is checking" under With Claude.
  - A pending check is the task's latest message, when it is a check with no row in `check_answers`. It ranks first in `wait_for_activity`, and its next step names `finish_check`.
  - `finish_check` is refused unless the task is `needs_review` with a pending check that Claude has read (`get_task`). It records the answer in `check_answers`.
  - Only `ok: true` on a `check_done` (the user ticked "Claude may mark it done") sets `done`. Everything else leaves the task with the user.
- **Claude may mark it done when it finishes** (`task_auto_done`): the Accept preview's checkbox sets or clears it with the accept (the message text doesn't change). The task page changes it only in `plan_accepted` and `in_progress`. With it on, `submit_for_review` without `test_steps` and with no unsent comment from the user sets `done` and stamps `used_at`. Claude reads the setting in the brief, the `in_progress` next step and `get_task`.
- **Priority** (`task_priority`, one row for High or Low; Normal has none) can change in any status and never affects the flow. `wait_for_activity` ranks by stage first, then priority, then task number. Claude sets it when filing (`create_task`) and, on a task it can see, with `set_priority`: its instructions say to do that only when the user asks, or on a task it filed.
- **Hold** (`task_not_before`, `task_waits_for`): the first day building may start and the tasks that must be done first. It is active while the task hasn't started (`draft`, `planning`, `waiting_for_me`, `plan_accepted`) and the day hasn't come (compared as `YYYY-MM-DD` in UTC) or a waited-for task isn't `done`; a closed one keeps blocking.
  - An active hold stops only the start of building: `start_implementation` refuses a `plan_accepted` task, `wait_for_activity` leaves it out, and its next step says it is on hold. Re-reading the brief of a task in progress is not a start. A message the user sends on a held task still ranks first, so Claude reads it. In the lists, a held `plan_accepted` row counts as unread (`unread_by_claude`) only such messages, not its acceptance, which the brief delivers when the hold is over; `waitsForClaude` (`web/src/turn.ts`) leaves the row out of the count behind the "run `/pm:work`" hint for the same reason.
  - `setHold` (the user, `PUT /api/tasks/:id/hold`) and `claudeSetHold` (`set_hold`) state the whole hold; an empty one clears it, in any status. Only `not_before` and `waits_for` are taken: any other field is refused, so a misspelled one can't read as an empty hold. Setting is refused in `in_progress`, `needs_review`, `done` and `closed`. The waited-for tasks must exist, be in the same project, not be the task itself, number at most 20 and make no circle. Claude must be able to see the task and every task it adds; the user may name their own drafts, and Claude then sees only that draft's number and status. Such a wait is the user's: Claude may keep it by naming the number again and is refused when it leaves it out. `set_hold` requires both fields (`null` and `[]` clear), and its reply names what the call took out of the old hold. The tasks that wait for a task are shown to Claude without the user's unsent drafts (`forClaude`).
  - `start_implementation` deletes the hold when it moves the task to `in_progress`, so a later plan revision doesn't inherit it. Both tables cascade with either task.
  - Nothing fires when the day comes: `wait_for_activity` returns at its timeout at the latest, and the next call hands the task out.
- **Notes on a task** (`add_note`): a `progress` row of kind `task_note`, on any task Claude can see and in any status, done and closed included. It sets no status, leaves `updated_at` alone and marks no message read, so it can't move a task or hide a reply. `task_notes_seen` holds the newest note the user has seen; the task page reports the note it shows (`POST /api/tasks/:id/notes/seen`), so a note that arrives while the page loads still marks the row. A note doesn't move a task, so a row with an unseen note is kept in view where its group is folded or cut short (`keepNoted`: Done beyond the latest few, Closed while folded, and the board's Closed column, which then holds only those tasks). The lists find notes through the index `progress_task_kind`. Notes can't be edited or deleted.
- **The short view** (`peek_tasks`, `claudePeekTasks`): read-only. It writes nothing, emits no change event and leaves every message undelivered, so looking at a task can't hide a reply the way `get_task` does. It is built from what Claude may already see: tasks that pass `visibleToClaude`, and of the user's side only how many messages are unread (for an accepted plan that hasn't started, without the acceptance itself), never a draft answer or comment. A number it can't show (no such task, another project, not released, another status) gets a line of its own and the rest still shows. At most 50 tasks a call.
- **Related tasks** are not stored: `getTaskDetail` scans the project's texts for `#N` with the shared rule in `server/domain/refs.ts` (the web's links use the same one), and lists same-project tasks this one mentions or that mention it.
- **Tags** (`task_tags`) are labels from a fixed set, validated in the domain. They can change in any status and never affect the flow. Claude can tag only tasks it can see.
- **Claim:** `claim_task` works only on released drafts, Claude's included. It is a single conditional UPDATE, so two sessions can't both claim a task.
- **Submitting a plan:** `submit_plan` is refused in these cases:
  - while the task is `waiting_for_me`, so a waiting plan can't change silently;
  - while the user has a message Claude hasn't read;
  - from revision 2 on, without a `changes` summary.

  Every submission creates a new revision, which needs acceptance again.
- **Accept:** refused while any question in the open revision has no answer.
- **Starting implementation:** `start_implementation` is the only path to `in_progress`. It requires an accepted revision whose questions all have sent answers.
- **Editing:**
  - Task text and images can change only while the task is a draft.
  - Answers and comments are drafts until a message carries them. After that they're frozen.
- **Question numbers** continue across revisions, so "Q3" always means one question. Claude is told the next number.

## Git context

Claude can attach where its work lives (`branch`, `worktree_path`, `pr_url`, `commit_sha`) to `start_implementation`, `report_progress` and `submit_for_review`. It is stored per task in `task_git`: each call overwrites the fields it passes and keeps the rest, so the branch from the start survives the PR link at review. The values are validated before anything is written, so a bad value refuses the whole call (no stray progress note). `pr_url` must be http(s) without credentials, because the UI renders it as a link. Claude's view and the brief show the context back to Claude, so a new session finds the worktree.

## What gets sent back

A reply (`revise`, `accept`, `review_changes`, `note`, `check`, `check_done`) is built from your draft answers and comments:
1. The preview returns the text and a hash of it.
2. Sending passes the hash back.
3. The server rebuilds the text and refuses with 412 if the hash differs.
4. The stored body is what MCP returns, verbatim, between `BEGIN/END MESSAGE FROM USER` markers.

Unsent answers and comments, and helper conversations, are never part of anything Claude reads.

## Problems

`server/problems.ts` owns the Problems page. Hooks call `problems.record()`, which never throws: recording must not change the answer the user or Claude gets.

- **Hooks:**
  - the REST error middleware (`server/api.ts`): refusals are warnings, except `not_found` and `conflict`; anything else is an error;
  - the app-level error handler (`server/app.ts`): body parsing and `/mcp`;
  - MCP tools (`server/mcp.ts`): refusals are warnings, a throw is an error and is rethrown;
  - the helper route;
  - sign-in (`server/auth.ts`);
  - browser reports (`POST /api/problems/report`, at most 20 a minute);
  - the process handlers and the clean-shutdown marker in `server/index.ts`.
- **Grouping:** source, level, where, and the message's first line with digits replaced by `#`. A repeat bumps the count, and a resolved group that repeats reopens as "came back".
- **Live updates:** problems go out on `/api/events` as `{"type":"problems"}`. Only the header count and the Problems page listen for them, and only a new or returning group notifies, at most every 5 seconds. A page whose load is refused therefore can't reload itself into a loop.
- **Keeping the stream open:** the browser retries a dropped `/api/events` stream by itself, but stops for good when the answer is an error, such as Caddy's 502 while the container restarts. `web/src/liveStream.ts` then opens a new stream every 5 seconds until one connects, and the pages refresh once it does.
- **Claude's last call:** two stamps in `app_meta`. One is written once a request is past the bearer check (`noteClaudeCall`). The other is written when a bearer token was refused (`noteRefusedCall`). Neither notifies.
- **Per project:** `noteClaudeCall` also stamps `claude_last_call:<project>` when the call names a project (`project`, or `name` for `register_project`) or a task (`task_id`, resolved with `projectNameOfTask`). `GET /api/projects` returns it as `claude_last_call_at`. The web app re-reads projects every 60 seconds while the tab is visible, and `web/src/presence.ts` turns the stamp and the number of tasks waiting for Claude into the "Claude is connected" line. `wait_for_activity` returns after at most 110 seconds, so a working Claude calls at least every two minutes: 3 minutes without a call means it isn't waiting on this project.

## What needs the user

`GET /api/needs-you` (`needsYou`) returns the task summaries the lists use, for every task with status `waiting_for_me` or `needs_review` and no unanswered check request: the same rule as a project's `needs_you`, so the list's length equals the sum of those counts. `web/src/inbox.ts` groups them by project. The page reloads on the same live events as the lists.

## Push

`server/push.ts` sends a notification to every browser that switched **Notify me** on, with Node's own crypto and no library.

- **Subscriptions:** `GET /api/push/key` gives the server's public key and `POST /api/push/subscribe` keeps what the browser's `PushSubscription` holds: an endpoint at the push service and two keys (`push_subscriptions`, the 20 newest). The server will POST to the endpoint, so it must be an `https` address with a public host name: no IP address, no `localhost`, no single-label or private-suffix name (a dot at the end doesn't change the name), no credentials in the URL. That is a check on the name; where the name resolves is checked when the request is made (below). `POST /api/push/unsubscribe` forgets one. The routes sit under `/api`, so public mode asks for the owner's session and refuses other origins.
- **The message:** one `aes128gcm` record per browser (RFC 8291): a new salt and a new P-256 key pair for every message, the content key and nonce derived from the shared secret and the subscription's own secret. `tests/push.test.ts` checks the output against the RFC's example byte for byte. The text is JSON, `{ title, body, url, tag }`, at most 3993 bytes; titles are cut long before that.
- **The sender:** a P-256 key pair made once and kept in `app_meta` (`vapid_keys`); a new pair would orphan every subscription. Each request carries `Authorization: vapid t=<ES256 token>, k=<public key>` (RFC 8292). The token names the push service (`aud`), expires in 12 hours, and gives a contact (`sub`): `PM_PUSH_CONTACT`, else the public URL, else a placeholder. Never a person's address unless they set one.
- **The request:** `TTL` a day, `Urgency: normal`, `Topic: pm-needs-you`, so an undelivered notification is replaced by the next instead of queued behind it. 404 or 410 means the subscription ended: it is deleted. The one exception is the test notification on switching on: the browser made that subscription a moment ago, so it stays and a warning is recorded (seen once from Google's push service; deleting it would leave the switch on with nobody to notify). Any other failure keeps it and records a warning with the push service's host. The endpoint itself is never recorded: whoever holds it can be sent to.
- **Only to public addresses:** `server/publicPost.ts` makes the request with `node:https` and its own `lookup`. The name's addresses are resolved once, the name is refused if any of them is not public (this machine, private and link-local ranges, carrier NAT, multicast, documentation ranges, IPv4 inside IPv6), and the connection goes to the addresses that were checked, so a name that changes its answer between check and connect gains nothing. An address written out is checked the same way. No redirect is followed, no connection is reused, the time limit is 10 seconds, and at most 2,000 characters of an answer are read (300 are recorded). The error names the host, never the address it resolved to.
- **When:** `watchNeedsYou` listens to the domain's changes and compares `needsYou()` with the ids it saw last. Ids that are new make a push; changes that come within 400 ms make one push together. One new task is named and its `url` is the task; several are counted, with the home page as `url`. What waited at startup, or while no browser was subscribed, is not news. Neither is a reopening, which puts a task in front of the user by their own hand: its change event carries `byUser`, and the watcher counts that task as seen.
- **In the browser:** `web/public/sw.js` shows a notification for every push (a browser cancels the subscription of a worker that stays silent) and caches nothing. A click focuses an open window and tells it where to go (`pm-open`), so nothing typed is lost to a reload; with no window it opens one. Either way only a place in the app: `/` and a hash. `web/src/useNotify.ts` holds the switch: push where the browser has a service worker and `PushManager`, otherwise the open tab's own notification on a desktop. The choice is stored per browser (`pm.notify`: `push`, or `1` for the open tab); on every visit with the switch on, the page sends the browser's current subscription again, and a choice from before push existed moves over to push. The switch and the subscription must not disagree, because a push names tasks: a switch-on that fails or runs out of time ends whatever it had subscribed (`within`, `forget`), switching off tells the server even when the browser can't end its own subscription, a visit with the switch off ends a subscription that was left behind, another tab follows the stored choice (`storage` event), and signing out ends the subscription before the form is posted (the stored choice stays, so signing in again subscribes again).
- **Installing:** `manifest.webmanifest` (standalone, start at `/`) and the icons: the tab icon's three lines on a full blue square, inside the middle circle that no Android icon mask crops, without transparency (iOS paints it black). An iPhone browser tab has no push: the home page tells the user to add the app to the Home Screen, found by `navigator.standalone === false`, not by the browser's name. In public mode these files are served before the sign-in check, because a phone fetches them without the session cookie.

## Waiting

Claude Code cuts off silent HTTP tool calls after 5 minutes and moves calls longer than 2 minutes into the background. So `wait_for_activity` returns after at most 110 seconds, and the `work` prompt calls it in a loop. A change in the project wakes it immediately.
