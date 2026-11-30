# Claude Files Tasks as Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `create_task` MCP tool files an issue or feature as a draft that waits for the user to send it, labeled "by Claude" in the UI.

**Architecture:** The rule lives in the domain (`server/domain/tasks.ts`), like every other rule: a new `claudeCreateTask` writes the task plus a row in a new `tasks_by_claude` table. Claude's visibility rule changes from "released only" to "released, or filed by Claude". The MCP tool and the UI only call the domain.

**Tech Stack:** Node 24 (TypeScript run directly), `node:sqlite`, Express 5, `@modelcontextprotocol/sdk`, zod 4, React 19, `node:test`.

**Spec:** `docs/superpowers/specs/2026-11-30-claude-files-tasks-design.md`

## Global Constraints

- Claude's drafts are created with `released = 0`; only the user's **Send to Claude** releases them.
- The user's own unsent drafts stay invisible to Claude (`list_tasks`, `get_task`, `claim_task`).
- `claim_task` refuses every unsent draft, Claude's included.
- No migration: the new table uses `CREATE TABLE IF NOT EXISTS`, like `task_git`.
- `INSTRUCTIONS` stays under 4096 characters (existing test in `tests/flow.test.ts`).
- The `/pm:work` text (`workPrompt()`) does not change, so `plugin/` does not change.

## Review Focus

1. **User's private draft next to Claude's:** Claude must list and read only its own; tested in Task 1.
2. **Claude claims its own unsent draft:** refused with "has not been released to Claude yet", not "may already be claimed"; tested in Task 1.
3. **Reused task id:** `tasks.id` is `INTEGER PRIMARY KEY` without AUTOINCREMENT, so after the user deletes Claude's newest draft, their next task can get the same id. The `tasks_by_claude` row must go with the delete (FK cascade) or the user's new draft would show as Claude's and be visible to it; tested in Task 1.
4. **Unregistered project or blank title:** refused with `not_found` / `invalid_input`; tested in Task 1 and over MCP in Task 2.
5. **`wait_for_activity` must not hand Claude its own unsent drafts as work;** tested in Task 1.

---

### Task 1: Domain: Claude files drafts, and sees only its own

**Files:**
- Modify: `server/db.ts` (new table after `task_git`, ~line 99)
- Modify: `server/domain/types.ts:120-129` (`TaskDetail`)
- Modify: `server/domain/tasks.ts` (`TaskSummary` ~line 64, `getTaskDetail` ~229, `listTasks` ~566, `visibleToClaude` ~591, `claudeListTasks` ~597, `claimTask` ~616, the returned object ~780)
- Test: `tests/domain.test.ts`

**Interfaces:**
- Produces: `domain.claudeCreateTask(input: { project: string; kind: Kind; title: string; body?: string }): Task`
- Produces: `TaskSummary.by_claude: number` (0 or 1) and `TaskDetail.by_claude: boolean`

- [ ] **Step 1: Write the failing tests** (append to `tests/domain.test.ts`; `setup()` and `errorCode()` already exist there)

```ts
test('claude files a task as an unsent draft; it sees its own drafts, never the user\'s', () => {
  const d = setup();
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'My private draft' });
  const filed = d.claudeCreateTask({ project: 'demo', kind: 'feature', title: 'Q7: replay speed', body: 'Recommend 2x.' });
  assert.equal(filed.status, 'draft');
  assert.equal(filed.released, 0);
  assert.deepEqual(d.claudeListTasks('demo').map((t) => t.task_id), [filed.id]);
  assert.match(d.claudeGetTask(filed.id).text, /Q7: replay speed/);
  assert.equal(errorCode(() => d.claudeGetTask(mine.id)), 'invalid_state');
  assert.equal(d.getTaskDetail(filed.id).by_claude, true);
  assert.equal(d.getTaskDetail(mine.id).by_claude, false);
  assert.deepEqual(d.listTasks('demo').map((t) => [t.title, t.by_claude]), [['Q7: replay speed', 1], ['My private draft', 0]]);
});

test('claude cannot claim its own draft until the user sends it', () => {
  const d = setup();
  const filed = d.claudeCreateTask({ project: 'demo', kind: 'issue', title: 'Follow-up' });
  assert.throws(() => d.claimTask(filed.id), /has not been released to Claude yet/);
  d.setReleased(filed.id, true);
  assert.equal(d.claimTask(filed.id).status, 'planning');
});

test('drafts claude filed are not work for wait_for_activity', () => {
  const d = setup();
  d.claudeCreateTask({ project: 'demo', kind: 'issue', title: 'Follow-up' });
  assert.deepEqual(d.actionable('demo'), []);
});

test('claude cannot file a task in an unregistered project or without a title', () => {
  const d = setup();
  assert.equal(errorCode(() => d.claudeCreateTask({ project: 'nope', kind: 'issue', title: 'x' })), 'not_found');
  assert.equal(errorCode(() => d.claudeCreateTask({ project: 'demo', kind: 'issue', title: '   ' })), 'invalid_input');
});

test('deleting a draft claude filed drops its label, so a reused task id stays private', () => {
  const d = setup();
  const filed = d.claudeCreateTask({ project: 'demo', kind: 'issue', title: 'Duplicate' });
  d.deleteTask(filed.id);
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Private' });
  assert.equal(d.getTaskDetail(mine.id).by_claude, false);
  assert.deepEqual(d.claudeListTasks('demo'), []);
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --disable-warning=ExperimentalWarning --test --test-name-pattern="claude (files|cannot (claim its|file))|drafts claude filed|deleting a draft claude" tests/domain.test.ts`
Expected: 5 failures (`d.claudeCreateTask is not a function`).

- [ ] **Step 3: Implement**

- `server/db.ts`, after `task_git`, with a comment in the same style:
  ```sql
  CREATE TABLE IF NOT EXISTS tasks_by_claude (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  );
  ```
- `claudeCreateTask(input)`: inside `tx(...)`, call the existing `createTask({ ...input, released: false })` and insert `(task.id, now())` into `tasks_by_claude`; return the task. Put it under `// ---------- Claude actions (MCP) ----------` and add it to the returned object's `// claude` group.
- `filedByClaude(taskId: number): boolean` (private helper, one `SELECT 1`).
- `visibleToClaude(task)`: throw only when the task is an unsent draft **and** not `filedByClaude(task.id)`. Keep the message.
- `claimTask`: after `visibleToClaude(task)`, throw `DomainError('invalid_state', \`Task ${task.id} has not been released to Claude yet.\`)` when `task.status === 'draft' && !task.released`.
- `claudeListTasks`: keep an unsent draft only when `filedByClaude(t.id)`.
- `listTasks` SQL: add `EXISTS(SELECT 1 FROM tasks_by_claude c WHERE c.task_id = t.id) AS by_claude`; add `by_claude: number` to `TaskSummary`.
- `getTaskDetail`: add `by_claude: filedByClaude(id)`; add `by_claude: boolean` to `TaskDetail` in `types.ts`.
- `nextStepFor` already says "Not released by the user yet. Do not work on it." for unsent drafts; leave it.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all tests pass (the existing `claude cannot claim a draft that is not released` and `unreleased drafts are invisible to Claude` included); `tsc` prints nothing.

- [ ] **Step 5: Commit**

```bash
git add server/db.ts server/domain/types.ts server/domain/tasks.ts tests/domain.test.ts
git commit -m "feat(domain): Claude files tasks as drafts the user must send"
```

### Task 2: MCP tool `create_task`, instructions and README

**Files:**
- Modify: `server/mcp.ts` (`INSTRUCTIONS` ~line 10-24, `list_tasks` description ~line 128, new tool after `list_tasks`)
- Modify: `README.md` ("The loop" step 1, "MCP tools" table)
- Test: `tests/flow.test.ts`

**Interfaces:**
- Consumes: `domain.claudeCreateTask(...)`, `TaskSummary.by_claude`, `TaskDetail.by_claude` (Task 1)
- Produces: MCP tool `create_task` with input `{ project: string; kind: 'issue' | 'feature'; title: string; body?: string }`

- [ ] **Step 1: Write the failing test** (append to `tests/flow.test.ts`; the `demo` project is registered earlier in that file)

```ts
test('Claude files a task over MCP; the UI shows it as a draft by Claude', async () => {
  assert.match(mcp.getInstructions() ?? '', /create_task/);
  const r = await tool('create_task', { project: 'demo', kind: 'issue', title: 'Filed by Claude', body: 'What and why.' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /waits for the user/);
  const id = Number(/task #(\d+)/.exec(r.text)![1]);
  const row = (await api('GET', '/api/projects/demo/tasks')).data.find((t: any) => t.id === id);
  assert.equal(row.by_claude, 1);
  assert.equal(row.released, 0);
  assert.equal((await api('GET', `/api/tasks/${id}`)).data.by_claude, true);
  assert.match((await tool('list_tasks', { project: 'demo' })).text, /Filed by Claude/);
  assert.equal((await tool('claim_task', { task_id: id })).isError, true);
  assert.equal((await tool('create_task', { project: 'nope', kind: 'issue', title: 'x' })).isError, true);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `node --disable-warning=ExperimentalWarning --test --test-name-pattern="Claude files a task over MCP" tests/flow.test.ts`
Expected: FAIL on the `/create_task/` match.

- [ ] **Step 3: Implement**

- `INSTRUCTIONS`, new rule 8: `8. To record new work you find (open questions, follow-ups), call create_task. It becomes a draft that waits for the user to send it; never plan or build it before then. Check list_tasks first so you don't file a task twice.`
- `list_tasks` description: `(drafts the user has not released are hidden, except the ones you filed)`.
- New tool `create_task`, title `File a task`, inputs `project` (the shared schema), `kind: z.enum(['issue', 'feature'])`, `title: z.string().min(1)`, `body: z.string().optional()` (described as Markdown: what, why, your recommendation). No `readOnlyHint`. Description says the task becomes a draft the user reviews and sends, and to check `list_tasks` for duplicates first. On success (task ids are written `#12`, like the other tools): `Filed task #${t.id} "${t.title}" as a draft in ${project}. It waits for the user to send it to you; do not work on it before list_tasks shows it as queued.` Errors go through `fail(e)` like the other tools.
- README: in "The loop" step 1, one sentence that Claude can file drafts too (`create_task`), marked **by Claude**, which you send or delete like your own. In "MCP tools", a `create_task` row: `Files an issue or feature as a draft. It waits for you to send it; Claude sees its own drafts, never yours.`

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass, including `Claude Code gets the rules and the /pm:work prompt` (instructions under 4096) and `tests/plugin.test.ts` (prompt unchanged).

- [ ] **Step 5: Commit**

```bash
git add server/mcp.ts README.md tests/flow.test.ts
git commit -m "feat(mcp): create_task files a draft for the user to send"
```

### Task 3: UI: label Claude's drafts

**Files:**
- Modify: `web/src/components/Status.tsx` (new `ByClaudeTag`)
- Modify: `web/src/pages/TaskList.tsx` (row, next to `KindTag`)
- Modify: `web/src/pages/TaskDetail.tsx` (`task-tags` ~line 124, `explain()` draft case ~line 17)
- Modify: `web/src/styles.css` (next to `.kind`, ~line 287)

**Interfaces:**
- Consumes: `TaskSummary.by_claude`, `TaskDetail.by_claude` (Task 1)
- Produces: `ByClaudeTag(): JSX.Element` in `web/src/components/Status.tsx`

- [ ] **Step 1: Implement**

- `ByClaudeTag` renders `<span className="by-claude" title="Claude filed this task">by Claude</span>`; style `.by-claude` like `.kind` with the `tone-claude` colors.
- Show it after `KindTag` in each task-list row when `t.by_claude`, and in the task page's `task-tags` when `d.by_claude`.
- `explain()`: for an unsent draft with `d.by_claude`, say `Claude filed this draft. It can read it but won't work on it until you send it.` The user's own drafts keep "Only you can see this draft…".

- [ ] **Step 2: Typecheck and build**

Run: `npm run typecheck && npm run build`
Expected: no type errors; Vite build succeeds.

- [ ] **Step 3: Look at it**

Run the app locally (`npm run dev`), file a task through MCP or the domain, and check: the list shows **by Claude** on the row in Drafts; the task page shows the tag and the new draft line; a user-created draft shows neither.

- [ ] **Step 4: Commit**

```bash
git add web/src/components/Status.tsx web/src/pages/TaskList.tsx web/src/pages/TaskDetail.tsx web/src/styles.css
git commit -m "feat(ui): mark the drafts Claude filed"
```
