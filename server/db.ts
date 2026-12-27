import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'feature')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  released INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  plan TEXT NOT NULL,
  changes TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  UNIQUE (task_id, number)
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  revision_id INTEGER NOT NULL REFERENCES revisions(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  options TEXT,
  recommendation TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  revision_id INTEGER REFERENCES revisions(id),
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);

CREATE TABLE IF NOT EXISTS answers (
  question_id INTEGER PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_message_id INTEGER REFERENCES messages(id)
);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_message_id INTEGER REFERENCES messages(id)
);

CREATE TABLE IF NOT EXISTS progress (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
-- A task's notes and progress are looked up for every row of a list.
CREATE INDEX IF NOT EXISTS progress_task_kind ON progress (task_id, kind);

-- Claude's notes on a task (progress rows of kind task_note): the newest one the user has seen on
-- the task's page. A newer note marks the task's row in the lists.
CREATE TABLE IF NOT EXISTS task_notes_seen (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  note_id INTEGER NOT NULL,
  seen_at TEXT NOT NULL
);

-- A hold: the first day Claude may start building the task (YYYY-MM-DD; the day begins at 00:00 UTC).
CREATE TABLE IF NOT EXISTS task_not_before (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  set_at TEXT NOT NULL
);

-- A hold: the tasks that must be done before Claude may start building this one.
CREATE TABLE IF NOT EXISTS task_waits_for (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  other_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  set_at TEXT NOT NULL,
  PRIMARY KEY (task_id, other_id)
);
CREATE INDEX IF NOT EXISTS task_waits_for_other ON task_waits_for (other_id);

-- Git context Claude reports while implementing. Latest values win; a field Claude
-- leaves out keeps its value. A separate table, so existing databases need no migration.
CREATE TABLE IF NOT EXISTS task_git (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  branch TEXT,
  worktree_path TEXT,
  pr_url TEXT,
  commit_sha TEXT,
  updated_at TEXT NOT NULL
);

-- Tasks Claude filed with create_task. They stay drafts until the user sends them, and Claude
-- may read them (never the user's own drafts). A separate table, so existing databases need no
-- migration; the cascade drops the row with its task, so a reused task id never inherits it.
CREATE TABLE IF NOT EXISTS tasks_by_claude (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

-- Labels on a task (question, qa, bug, ops, manual). The domain validates them.
CREATE TABLE IF NOT EXISTS task_tags (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (task_id, tag)
);

-- A task's priority when it isn't normal. It orders Claude's work within a stage, and the user's lists.
CREATE TABLE IF NOT EXISTS task_priority (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  priority TEXT NOT NULL CHECK (priority IN ('high', 'low')),
  set_at TEXT NOT NULL
);

-- Tasks the user closed ("won't do"), with their reason. The task's status is 'closed'.
CREATE TABLE IF NOT EXISTS task_closed (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT '',
  closed_at TEXT NOT NULL
);

-- The status a task had when the user closed it, so reopening puts it back there. A task closed
-- before this table existed has no row; its status is then worked out from its plan.
CREATE TABLE IF NOT EXISTS task_closed_from (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  status TEXT NOT NULL
);

-- The last time the user reopened a done or closed task, and which of the two it was.
CREATE TABLE IF NOT EXISTS task_reopened (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL,
  reopened_at TEXT NOT NULL
);

-- A check request that no longer waits for Claude: the user marked the task done themselves before
-- Claude answered, and reopened it later.
CREATE TABLE IF NOT EXISTS check_dropped (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  dropped_at TEXT NOT NULL
);

-- The user's "Claude may mark it done when it finishes" (ticked when accepting a plan, changeable
-- until Claude finishes). used_at: when submit_for_review marked the task done because of it.
CREATE TABLE IF NOT EXISTS task_auto_done (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  set_at TEXT NOT NULL,
  used_at TEXT
);

-- Checklists Claude gives the user (create_task or submit_for_review). Sending the results sets
-- sent_message_id on every step of the round, which freezes it.
CREATE TABLE IF NOT EXISTS test_steps (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  action TEXT NOT NULL,
  expected TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_message_id INTEGER REFERENCES messages(id),
  UNIQUE (task_id, round, idx)
);

-- The user's draft result per step.
CREATE TABLE IF NOT EXISTS test_results (
  step_id INTEGER PRIMARY KEY REFERENCES test_steps(id) ON DELETE CASCADE,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('pass', 'fail', 'skip')),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- Screenshots on a test step or a comment (exactly one of the two). Claude sees them once sent.
CREATE TABLE IF NOT EXISTS reply_images (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id INTEGER REFERENCES test_steps(id) ON DELETE CASCADE,
  comment_id INTEGER REFERENCES comments(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  sent_message_id INTEGER REFERENCES messages(id),
  CHECK ((step_id IS NULL) <> (comment_id IS NULL))
);

-- Claude's answer to "Ask Claude to check" (message kinds check and check_done), one per check.
CREATE TABLE IF NOT EXISTS check_answers (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ok INTEGER NOT NULL,
  note TEXT NOT NULL,
  marked_done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Public mode only (PM_PUBLIC_URL): OAuth for MCP clients, and the owner's browser sessions.
-- Codes, tokens and session ids are stored as SHA-256 hashes; expires_at is in epoch seconds.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  info TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_sessions (
  id_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- The Problems page: one row per kind of error or warning (server/problems.ts).
CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  level TEXT NOT NULL CHECK (level IN ('error', 'warning')),
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  where_ TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 1,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  resolved_at TEXT,
  came_back INTEGER NOT NULL DEFAULT 0,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS problems_open ON problems (resolved_at, level, last_at);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Browsers that switched on Notify me. The endpoint is a secret address at the browser vendor's
-- push service; the two keys encrypt each message so that only that browser can read it.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Who runs a task: the profile, model and effort the user picked. A null column means the runner's
-- default; with nothing picked there is no row. The domain validates the values, so the lists can grow.
CREATE TABLE IF NOT EXISTS task_execution_config (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  agent_profile TEXT,
  model TEXT,
  effort_level TEXT,
  set_at TEXT NOT NULL
);

-- Runners: programs on the user's machines that start agents for tasks. info is JSON (host, version,
-- the projects it serves and how each delivers, its drivers' health, how many runs are going).
CREATE TABLE IF NOT EXISTS runners (
  id TEXT PRIMARY KEY,
  info TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

-- What a runner last reported about a task: the run's state, the session it uses, the step
-- (item_key) and how often that step was tried, and in words why the task is not moving (detail).
-- A row also says that a runner has run the task before, which keeps the task with the runner.
CREATE TABLE IF NOT EXISTS task_runtime (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  runner_id TEXT NOT NULL,
  execution_location TEXT NOT NULL,
  agent_profile TEXT,
  session_id TEXT,
  cloud_session_url TEXT,
  state TEXT NOT NULL,
  item_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  updated_at TEXT NOT NULL
);

-- A build as an agent of a runner handed it in. next is the step it waits for: verify (the runner
-- checks it), review, fix (its builder), finish (the orchestrator), deliver (the runner pushes it
-- and opens the pull request), or over. outcome says what became of it, and the newest ones are
-- counted: how often in a row it was refused, or sent back.
CREATE TABLE IF NOT EXISTS hand_ins (
  id INTEGER PRIMARY KEY,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  revision_id INTEGER NOT NULL,
  next TEXT NOT NULL,
  outcome TEXT,
  deliver TEXT,
  by_orchestrator INTEGER NOT NULL DEFAULT 0,
  builder TEXT,
  session_id TEXT,
  summary TEXT NOT NULL,
  test_steps TEXT NOT NULL DEFAULT '[]',
  branch TEXT,
  commit_sha TEXT,
  base_sha TEXT,
  tests TEXT,
  refusal TEXT,
  stuck TEXT,
  mark TEXT,
  mark_reason TEXT,
  late_told_at TEXT,
  rebased INTEGER NOT NULL DEFAULT 0,
  undelivered TEXT,
  created_at TEXT NOT NULL,
  verified_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS hand_ins_task ON hand_ins (task_id, id);

-- What a reviewer said of a hand-in. One that was not reviewed after all has its reason in mark_reason.
CREATE TABLE IF NOT EXISTS reviews (
  hand_in_id INTEGER PRIMARY KEY REFERENCES hand_ins(id) ON DELETE CASCADE,
  commit_sha TEXT NOT NULL,
  verdict TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  problems TEXT NOT NULL DEFAULT '[]',
  profile TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  created_at TEXT NOT NULL
);

-- What the owner said about the review of one task. No row: as the runner's settings say.
CREATE TABLE IF NOT EXISTS task_review (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  wanted INTEGER,
  profile TEXT
);

-- Who the owner wants to build one task, and with which model. No row: as the plan says.
CREATE TABLE IF NOT EXISTS task_builder (
  task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  builder TEXT NOT NULL,
  model TEXT
);

-- Who a plan suggests to build it, and why.
CREATE TABLE IF NOT EXISTS plan_builders (
  revision_id INTEGER PRIMARY KEY REFERENCES revisions(id) ON DELETE CASCADE,
  builder TEXT NOT NULL,
  why TEXT NOT NULL
);

-- The sessions of a task that are gone on in: of who builds it (work), and of the orchestrator that
-- finishes it (finish). A review has none here: each one starts anew.
CREATE TABLE IF NOT EXISTS task_sessions (
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  agent_profile TEXT,
  session_id TEXT,
  PRIMARY KEY (task_id, role)
);

-- A refresh token that was exchanged stays usable for a short time, in case the answer was lost on
-- the way: until the time in until, or until one of the tokens issued in its place is used.
CREATE TABLE IF NOT EXISTS oauth_refresh_grace (
  old_token_hash TEXT PRIMARY KEY,
  new_access_hash TEXT NOT NULL,
  new_refresh_hash TEXT NOT NULL,
  until INTEGER NOT NULL
);
`;

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}
