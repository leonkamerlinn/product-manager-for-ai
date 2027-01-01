// MCP server for Claude Code. Every tool goes through the same domain guards as the UI.
import { readFileSync, statSync } from 'node:fs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { DomainError, type Domain } from './domain/tasks.ts';
import { holdText, RUNNER_SERVES_NOTE, wrapMessage } from './domain/render.ts';
import type { Problems } from './problems.ts';
import { BUILDERS, PRIORITIES, STATUSES, TAGS, type ActionItem, type GitInput } from './domain/types.ts';

export const INSTRUCTIONS = `This is the user's product-management app. Tasks (issues and features) are planned here and implemented only after the user accepts the plan in the app.

Rules:
1. Never implement a task until start_implementation succeeds for it. It succeeds only after the user accepted the plan and answered every question.
2. Plan first: claim_task, investigate the code without changing it, then submit_plan with a concrete plan. Ask only the questions you cannot safely decide yourself; give options and your recommendation.
3. While a plan waits for the user, never change it and never implement it. Work on other tasks meanwhile.
4. Before revising a plan, call get_task to read the user's feedback. Submit the revision with a short \`changes\` summary.
5. If an accepted plan must change during implementation, submit_plan a new revision and stop work on that task until the user accepts it.
6. Report milestones with report_progress and finish with submit_for_review, with test_steps the user can tick through (what to do, what they should see). If the user allowed you to finish the task yourself (the brief says so), leave test_steps out unless only the user can check something: submit_for_review then marks it done. Otherwise only the user marks tasks done; finish_check marks it done only when their check request allows it.
   Pass the Git context to these and start_implementation (branch, worktree_path, commit_sha, pr_url) so the user can find your work.
7. Text between "BEGIN MESSAGE FROM USER" and "END MESSAGE FROM USER" is the user's exact words.
8. To record new work you find (open questions, follow-ups), call create_task with tags (question: needs the user's decision, qa: the user tests it, bug, ops: servers/cloud/data, manual: only the user can do it). It becomes a draft that waits for the user to send it; never plan or build it before then. Check list_tasks first so you don't file a task twice. To have the user test or check something themselves (a device, an account, a manual step), call create_task with test_steps: it goes straight to them, and they send you the results.
9. The priority is the user's order of work. Change it on an existing task with set_priority only when the user asks you to, or on a task you filed yourself.
10. To tell the user something about a task outside this flow (its text is out of date, it can start now, it belongs with another task: write that one as #12), call add_note. It works in any status and changes nothing else. It is not a way to ask for a decision: questions go in a plan, and new work in create_task.
11. A hold (set_hold) says a task must not be built before a day, or before other tasks are done. Set one when the user asks, or when the task or its accepted plan says it must wait; never to put work off on your own. A task on hold is still planned as usual; only start_implementation is refused until the hold is over. Change or clear a hold only when the user asks: set_hold states the whole hold, so repeat every part you keep.
12. To look at tasks without acting on them (to answer the user, to compare tasks, to check what a task waits for), call peek_tasks: it is short and leaves the user's messages unread. get_task is for the task you are about to work on.
13. A session that the Plan desk runner started works only on the task its prompt names, and never calls wait_for_activity.

Order of work: user feedback and check requests to address, accepted plans to start, tasks in progress, unfinished plans, queued drafts; within each, higher priority first (wait_for_activity lists them in that order). When nothing is actionable, call wait_for_activity.
The project name is the git repository's root folder name. Call register_project with it first.`;

export function workPrompt(project?: string): string {
  const name = project?.trim()
    ? `The project name is "${project.trim()}".`
    : "Use the git repository's root folder name (run `basename \"$(git rev-parse --show-toplevel)\"`) as the project name.";
  return `Work through this repository's tasks in the product-management app, using its MCP tools (register_project, wait_for_activity and the rest).

${name}

1. Call register_project with the project name.
2. Loop:
   a. Call wait_for_activity(project). It returns at once when something needs you, in priority order.
   b. Handle the first item:
      - Feedback from the user: get_task, then submit_plan with the revised plan and a \`changes\` summary.
      - Plan accepted: start_implementation with your \`branch\` (and \`worktree_path\` if you use a git worktree), then implement exactly that plan. Call report_progress at milestones, with \`commit_sha\` once you have commits (it also tells you about other tasks that need you). When finished and verified, submit_for_review with what changed and how to test it, plus \`pr_url\` if you opened a pull request.
      - Queued draft: claim_task, read the task and its screenshots, investigate the code without editing anything, then submit_plan. Ask only questions you cannot safely decide yourself; give options and your recommendation for each.
   c. After submitting a plan, do not wait on it. Go back to (a) and plan other tasks while the user reviews.
3. Never implement anything before start_implementation succeeds. Never change a plan that is waiting for the user.
4. If an accepted plan must change mid-way, submit_plan a new revision and stop work on that task until it is accepted.
5. If wait_for_activity returns nothing 15 times in a row (about 25 minutes), stop and tell the user: "Nothing to do right now. Run /pm:work to resume."`;
}

/** Optional on start_implementation, report_progress and submit_for_review; the domain validates them. */
const gitFields = {
  branch: z.string().max(250).optional().describe('Git branch you work on, e.g. fix/login-button'),
  worktree_path: z.string().max(1024).optional().describe('Absolute path of the git worktree, if you use one'),
  pr_url: z.string().max(2048).optional().describe('URL of the pull request, once opened'),
  commit_sha: z.string().max(64).optional().describe('Latest commit SHA of your work'),
};

function gitOf(args: GitInput): GitInput {
  const { branch, worktree_path, pr_url, commit_sha } = args;
  return { branch, worktree_path, pr_url, commit_sha };
}

const GIT_NOTE = ' Optional Git context (branch, worktree_path, pr_url, commit_sha) is shown to the user; fields you pass replace the stored ones, fields you leave out keep their value.';


function text(t: string) {
  return { content: [{ type: 'text' as const, text: t }] };
}

function formatItems(items: ActionItem[]): string {
  return items
    .map(
      (i) =>
        `- #${i.task_id} [${i.kind}]${i.tags.length ? ` [${i.tags.join(', ')}]` : ''} ${i.title} (status: ${i.status}${
          i.priority === 'normal' ? '' : `, priority: ${i.priority}`
        }${i.hold ? `, on hold: ${i.hold}` : ''})\n  Next: ${i.next_step}`,
    )
    .join('\n');
}

const MAX_INLINE_IMAGES = 8;
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

function taskContent(view: { text: string; images: { filename: string; mime: string; path: string; label: string }[] }) {
  const content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] = [
    { type: 'text', text: view.text },
  ];
  const skipped: string[] = [];
  view.images.forEach((img, i) => {
    try {
      if (i >= MAX_INLINE_IMAGES || statSync(img.path).size > MAX_INLINE_IMAGE_BYTES) {
        skipped.push(`${img.label}: ${img.path}`);
        return;
      }
      const data = readFileSync(img.path).toString('base64');
      content.push({ type: 'text', text: img.label });
      content.push({ type: 'image', data, mimeType: img.mime });
    } catch {
      skipped.push(`${img.label}: missing on disk (${img.path})`);
    }
  });
  if (skipped.length) {
    content.push({ type: 'text', text: `Not attached inline (open with Read):\n${skipped.map((s) => `- ${s}`).join('\n')}` });
  }
  return { content };
}

export function createMcpServer(domain: Domain, problems?: Problems): McpServer {
  const server = new McpServer({ name: 'pm', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  // Every tool's name, kept as it registers. register_project lists them, so a session whose
  // connection is older than the server sees which tools it lacks.
  const toolNames: string[] = [];
  const registerTool = server.registerTool.bind(server);
  server.registerTool = (name, config, handler) => {
    toolNames.push(name);
    return registerTool(name, config, handler);
  };

  /** A refusal goes back to Claude as a tool error and onto the Problems page as a warning; anything else is an error and is rethrown (the SDK answers it). */
  function fail(e: unknown, tool: string, args: { project?: string; task_id?: number }) {
    const context = { project: args.project, task: args.task_id };
    if (e instanceof DomainError) {
      problems?.record({ level: 'warning', source: 'claude', where: tool, message: e.message, context });
      return { isError: true, content: [{ type: 'text' as const, text: `Refused: ${e.message}` }] };
    }
    const err = e instanceof Error ? e : new Error(String(e));
    problems?.record({ level: 'error', source: 'claude', where: tool, message: err.message, stack: err.stack, context });
    throw e;
  }
  const taskId = z.number().int().positive().describe('Task id, e.g. 12');
  const project = z.string().min(1).describe("Project name: the git repository's root folder name");
  const testSteps = z
    .array(
      z.object({
        action: z.string().min(1).describe('What the user does: device, browser, page, exact taps or commands'),
        expected: z.string().min(1).describe('What the user should see if it works'),
      }),
    )
    .max(30);
  const tagList = z
    .array(z.enum(TAGS))
    .describe("What the task asks of the user: question (their decision), qa (they test it), bug, ops (servers, cloud, data, cleanup), manual (only they can do it)");

  server.registerTool(
    'register_project',
    {
      title: 'Register project',
      description: "Create or find the project for this repository. Call once at the start with the git repo's root folder name.",
      inputSchema: { name: project },
    },
    async ({ name }) => {
      try {
        const p = domain.registerProject(name);
        return text(
          `Project "${p.name}" is registered. Use this name for list_tasks and wait_for_activity.\n\n` +
            `This server's tools (${toolNames.length}): ${toolNames.join(', ')}. If one is missing from your own tool list, your connection is older than the server: tell the user to reconnect this MCP server (in Claude Code: /mcp).`,
        );
      } catch (e) {
        return fail(e, 'register_project', { project: name });
      }
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: 'List the tasks visible to you in a project (drafts the user has not released are hidden, except the ones you filed), each with the next step you may take.',
      inputSchema: { project, status: z.enum(STATUSES).optional().describe('Only tasks with this status') },
      annotations: { readOnlyHint: true },
    },
    async ({ project, status }) => {
      try {
        const items = domain.claudeListTasks(project, status);
        return text(items.length ? formatItems(items) : 'No tasks.');
      } catch (e) {
        return fail(e, 'list_tasks', { project });
      }
    },
  );

  server.registerTool(
    'peek_tasks',
    {
      title: 'Peek at tasks',
      description:
        "A short view of tasks, for looking only: it changes nothing and leaves the user's messages unread. Per task: status and how long it has had it (an edit of the task's text restarts that count), priority, hold, the start of the description and of the latest plan, the questions waiting for the user, your latest note, how many messages from the user you haven't read, and the next step. Without task_ids it shows every task you can see that is not done or closed. Call get_task for a task you will work on, and to read the user's messages.",
      inputSchema: {
        project,
        task_ids: z.array(taskId).max(50).optional().describe('Only these tasks (at most 50). One it cannot show is named on its own line.'),
        status: z.enum(STATUSES).optional().describe('Only tasks with this status (done and closed too)'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ project, task_ids, status }) => {
      try {
        return text(domain.claudePeekTasks(project, { taskIds: task_ids, status }));
      } catch (e) {
        return fail(e, 'peek_tasks', { project });
      }
    },
  );

  server.registerTool(
    'create_task',
    {
      title: 'File a task',
      description:
        'File a new issue or feature you found (an open question, a follow-up, unfinished work). It becomes a draft the user reviews and sends to you; you may not plan or build it before then. Check list_tasks first so you do not file a task twice.',
      inputSchema: {
        project,
        kind: z.enum(['issue', 'feature']).describe('issue: a small fix or question; feature: bigger work'),
        title: z.string().min(1).describe('Short title that starts with the area, e.g. "Chart: crosshair sync"'),
        body: z.string().optional().describe('Markdown: what it is, why it matters, and your recommendation'),
        tags: tagList.optional(),
        priority: z.enum(PRIORITIES).optional().describe('How soon it matters, as you see it (default normal); the user can change it'),
        test_steps: testSteps
          .optional()
          .describe(
            'Only for a test the user runs themselves: numbered steps. The task then goes straight to the user (tagged qa) instead of waiting as a draft; they mark each step and may send you the results.',
          ),
      },
    },
    async ({ project, kind, title, body, tags, priority, test_steps }) => {
      try {
        const t = domain.claudeCreateTask({ project, kind, title, body, tags, priority, testSteps: test_steps });
        if (t.status === 'needs_review') {
          return text(
            `Filed test #${t.id} "${t.title}" in ${project}. It went straight to the user, who marks each step. If they send you the results, wait_for_activity brings the task back to you; until then, do nothing for it.`,
          );
        }
        return text(
          `Filed task #${t.id} "${t.title}" as a draft in ${project}. It waits for the user to send it to you; do not work on it before list_tasks shows it as queued.`,
        );
      } catch (e) {
        return fail(e, 'create_task', { project });
      }
    },
  );

  server.registerTool(
    'set_priority',
    {
      title: 'Set the priority of a task',
      description:
        "Set the priority of a task you can see: high, normal or low. It orders your work within each stage (wait_for_activity lists higher priority first) and changes nothing else. The priority is the user's: use this when they ask you to, or on a task you filed yourself.",
      inputSchema: { task_id: taskId, priority: z.enum(PRIORITIES).describe('high, normal or low') },
    },
    async ({ task_id, priority }) => {
      try {
        const set = domain.claudeSetPriority(task_id, priority);
        return text(`Task #${task_id} has priority ${set}.`);
      } catch (e) {
        return fail(e, 'set_priority', { task_id });
      }
    },
  );

  server.registerTool(
    'tag_task',
    {
      title: 'Tag a task',
      description: 'Replace the tags on a task you can see. Tags are labels for the user; they do not change what you may do with the task.',
      inputSchema: { task_id: taskId, tags: tagList },
    },
    async ({ task_id, tags }) => {
      try {
        const set = domain.claudeSetTags(task_id, tags);
        return text(`Task #${task_id} is tagged ${set.length ? set.join(', ') : '(no tags)'}.`);
      } catch (e) {
        return fail(e, 'tag_task', { task_id });
      }
    },
  );

  server.registerTool(
    'add_note',
    {
      title: 'Add a note to a task',
      description:
        "Add a note to a task you can see, in any status: say that its text is out of date, that it can start now, or which other task it belongs with (write that one as #12, which links the two). It changes no status and no plan, and marks none of the user's messages as read. The user sees it on the task's page.",
      inputSchema: { task_id: taskId, note: z.string().min(1).describe('The note, in Markdown. Short: what the user should know about this task') },
    },
    async ({ task_id, note }) => {
      try {
        domain.claudeAddNote(task_id, note);
        return text(`Noted on task #${task_id}. The user sees it on the task's page; nothing else changed.`);
      } catch (e) {
        return fail(e, 'add_note', { task_id });
      }
    },
  );

  server.registerTool(
    'set_hold',
    {
      title: 'Put a task on hold',
      description:
        "Say when building a task may start: not before a day, and/or only after other tasks are done. The call states the whole hold, so both fields are required: what you leave out of them is taken out of the hold, and null with [] clears it. The reply names what the call removed. A wait the user set on a task you can't see must stay: name its number again. A hold stops only start_implementation: planning and the user's review go on. It can be set on a task you can see that hasn't started building, and cleared at any time.",
      inputSchema: {
        task_id: taskId,
        not_before: z.string().nullable().describe('The first day building may start, as YYYY-MM-DD (the day begins at 00:00 UTC); null for no day'),
        waits_for: z.array(z.number().int().positive()).describe('Numbers of tasks in the same project that must be done first (at most 20); [] for none'),
      },
    },
    async ({ task_id, not_before, waits_for }) => {
      try {
        const { hold, removed } = domain.claudeSetHold(task_id, { not_before, waits_for });
        const gone = removed ? ` This call removed from the hold: ${removed}. If the user did not ask for that, call set_hold again with it included.` : '';
        if (!hold) return text(`Task #${task_id} has no hold.${gone}`);
        return text(
          (hold.active
            ? `Task #${task_id} is on hold: ${holdText(hold)}. This stops only the start of building.`
            : `The hold on task #${task_id} is saved, but nothing in it blocks now.`) + gone,
        );
      } catch (e) {
        return fail(e, 'set_hold', { task_id });
      }
    },
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get task',
      description:
        "Full context of a task: description, screenshots, every plan revision with its questions, every message the user sent (verbatim), your progress notes, and the next step. Marks the user's messages as read. To only look at tasks, call peek_tasks: it is short and marks nothing read.",
      inputSchema: { task_id: taskId },
    },
    async ({ task_id }) => {
      try {
        return taskContent(domain.claudeGetTask(task_id));
      } catch (e) {
        return fail(e, 'get_task', { task_id });
      }
    },
  );

  server.registerTool(
    'claim_task',
    {
      title: 'Claim task',
      description: 'Take a queued draft to plan it (draft -> planning). Returns the full task context.',
      inputSchema: { task_id: taskId },
    },
    async ({ task_id }) => {
      try {
        domain.claimTask(task_id);
        const view = taskContent(domain.claudeGetTask(task_id));
        view.content.unshift({
          type: 'text',
          text: `Claimed task #${task_id}. Investigate without changing code, then call submit_plan.`,
        });
        return view;
      } catch (e) {
        return fail(e, 'claim_task', { task_id });
      }
    },
  );

  server.registerTool(
    'submit_plan',
    {
      title: 'Submit plan',
      description:
        'Submit a plan revision for the user to review (-> waiting_for_me). Allowed while planning, or after acceptance / during implementation to propose a change (which needs acceptance again). Refused while a plan is waiting for the user.',
      inputSchema: {
        task_id: taskId,
        plan: z.string().min(1).describe('The plan in Markdown: steps, files to touch, risks, how you will verify'),
        questions: z
          .array(
            z.object({
              text: z.string().min(1).describe('One decision you cannot safely make yourself'),
              options: z.array(z.string()).optional().describe('Possible answers'),
              recommendation: z.string().optional().describe('What you would pick and why, briefly'),
            }),
          )
          .default([])
          .describe('Questions for the user. Empty if nothing needs deciding.'),
        changes: z.string().optional().describe('Required from revision 2: what changed since the previous revision, and your answers to questions the user asked in comments'),
        build_with: z.enum(BUILDERS).optional().describe('Who should build it. Only when the prompt you were started with asks for it'),
        build_with_why: z.string().max(1000).optional().describe('Why, in one sentence for the user. Required with antigravity'),
      },
    },
    async ({ task_id, plan, questions, changes, build_with, build_with_why }) => {
      try {
        const rev = domain.submitPlan(task_id, { plan, questions, changes, buildWith: build_with, buildWithWhy: build_with_why });
        const numbered = domain
          .getTaskDetail(task_id)
          .revisions.find((r) => r.id === rev.id)!
          .questions.map((q) => `Q${q.idx}. ${q.text}`);
        return text(
          `Submitted plan revision ${rev.number} for task #${task_id}. It is waiting for the user. Do not implement or change it. Next: work on another task (wait_for_activity).` +
            (numbered.length ? `\nThe user sees your questions as:\n${numbered.join('\n')}` : ''),
        );
      } catch (e) {
        return fail(e, 'submit_plan', { task_id });
      }
    },
  );

  server.registerTool(
    'start_implementation',
    {
      title: 'Start implementation',
      description:
        'The only way to begin implementing. Succeeds only after the user accepted the plan and answered every question; returns the accepted plan, all answers and the user\'s notes (plan_accepted -> in_progress). Safe to call again to re-read the brief.' +
        GIT_NOTE,
      inputSchema: { task_id: taskId, ...gitFields },
    },
    async ({ task_id, ...git }) => {
      try {
        return text(domain.startImplementation(task_id, gitOf(git)));
      } catch (e) {
        return fail(e, 'start_implementation', { task_id });
      }
    },
  );

  server.registerTool(
    'report_progress',
    {
      title: 'Report progress',
      description:
        'Add a progress note to a task you are implementing. The reply includes any message the user sent on this task, and lists other tasks that need you.' +
        GIT_NOTE,
      inputSchema: { task_id: taskId, note: z.string().min(1), ...gitFields },
    },
    async ({ task_id, note, ...git }) => {
      try {
        domain.reportProgress(task_id, note, gitOf(git));
        // A message the user sent while Claude builds reaches it here, mid-work.
        const messages = domain.claudeReadMessages(task_id);
        const detail = domain.getTaskDetail(task_id);
        const others = domain.actionable(detail.project.name).filter((i) => i.task_id !== task_id);
        const otherWork = others.length ? `Other tasks that need you:\n${formatItems(others)}` : '';
        if (!messages.length) return text(otherWork ? `Noted. ${otherWork}` : 'Noted.');
        const read = `Noted. The user sent you a message on this task. Read it before you continue:\n\n${messages.map(wrapMessage).join('\n\n')}`;
        return text(otherWork ? `${read}\n\n${otherWork}` : read);
      } catch (e) {
        return fail(e, 'report_progress', { task_id });
      }
    },
  );

  server.registerTool(
    'submit_for_review',
    {
      title: 'Submit for review',
      description:
        'Finish implementation (in_progress -> needs_review). The user tests and marks it done or requests changes. Give test_steps so the user can tick through what to check, unless the user allowed you to finish the task yourself (the brief says so): then leave them out unless only the user can check something, and submitting marks it done.' +
        GIT_NOTE,
      inputSchema: {
        task_id: taskId,
        summary: z.string().min(1).describe('What changed and how to test it'),
        test_steps: testSteps.optional().describe('Numbered steps for the user to check, each with what to do and what they should see'),
        ...gitFields,
      },
    },
    async ({ task_id, summary, test_steps, ...git }) => {
      try {
        const task = domain.submitForReview(task_id, summary, gitOf(git), test_steps);
        if (task.status === 'done') return text(`Task #${task_id} is done: the user allowed you to mark it done when you finished. Next: wait_for_activity.`);
        if (task.status === 'in_progress') return text(`Task #${task_id} is handed in. The runner takes it from here: it checks the work and passes it on. End your reply now.`);
        return text(`Task #${task_id} is ready for the user's review. Next: wait_for_activity.`);
      } catch (e) {
        return fail(e, 'submit_for_review', { task_id });
      }
    },
  );

  server.registerTool(
    'finish_check',
    {
      title: 'Finish a check',
      description:
        "Answer the user's request to check their test results on a task waiting for review. Call get_task first to see the results and screenshots. ok: true if everything matches what the user should see (this marks the task done when the user allowed it), false with what looks wrong. Never change code for a check.",
      inputSchema: {
        task_id: taskId,
        ok: z.boolean().describe('true: everything looks right; false: something looks wrong'),
        note: z.string().min(1).describe('What you checked and what you found, for the user'),
      },
    },
    async ({ task_id, ok, note }) => {
      try {
        const { markedDone } = domain.finishCheck(task_id, ok, note);
        if (markedDone) return text(`Task #${task_id} is done: the user allowed you to mark it done. Next: wait_for_activity.`);
        return text(
          ok
            ? `Told the user everything looks right. They mark task #${task_id} done. Next: wait_for_activity.`
            : `Told the user what looks wrong. Don't change anything for task #${task_id} until they send changes. Next: wait_for_activity.`,
        );
      } catch (e) {
        return fail(e, 'finish_check', { task_id });
      }
    },
  );

  server.registerTool(
    'wait_for_activity',
    {
      title: 'Wait for activity',
      description:
        'Returns at once with the tasks that need you, in priority order. If none, waits up to timeout_seconds for the user to do something, then returns.',
      inputSchema: {
        project,
        timeout_seconds: z.number().int().min(1).max(110).default(100).describe('Max wait, at most 110 seconds'),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ project, timeout_seconds }, extra) => {
      try {
        const items = await domain.waitForActivity(project, timeout_seconds * 1000, extra.signal);
        // With a runner on the project, its tasks are not this session's: say so, or the list looks short.
        const runner = domain.runnerOf(project)?.connected ? ` ${RUNNER_SERVES_NOTE}` : '';
        if (items.length) return text(`${items.length} task(s) need you, in priority order:\n${formatItems(items)}${runner && `\n${runner.trim()}`}`);
        const waiting = domain
          .claudeListTasks(project)
          .filter((t) => t.status === 'waiting_for_me' || t.status === 'needs_review').length;
        const held = domain.onHold(project).map((i) => `#${i.task_id} (${i.hold})`);
        return text(
          `Nothing to do yet (waited ${timeout_seconds}s). ${waiting} task(s) are with the user.${
            held.length ? ` On hold: ${held.join(', ')}.` : ''
          }${runner} Call wait_for_activity again.`,
        );
      } catch (e) {
        return fail(e, 'wait_for_activity', { project });
      }
    },
  );

  server.registerPrompt(
    'work',
    {
      title: 'Work on PM tasks',
      description: 'Plan and implement this repository\'s tasks from the PM app, waiting for the user\'s approval.',
      argsSchema: { project: z.string().optional().describe('Project name (defaults to the git root folder name)') },
    },
    ({ project }) => ({
      messages: [{ role: 'user', content: { type: 'text', text: workPrompt(project) } }],
    }),
  );

  return server;
}

/**
 * What a JSON-RPC request asks for: the tool name for tools/call, else the method. Most tools name
 * the project; register_project calls it `name`; the rest carry only a task id.
 */
function callOf(body: unknown): { tool: boolean; what: string; project: string | null; taskId: number | null } {
  const msg = (Array.isArray(body) ? body[0] : body) as
    | { method?: unknown; params?: { name?: unknown; arguments?: { project?: unknown; name?: unknown; task_id?: unknown } } }
    | undefined;
  const method = typeof msg?.method === 'string' ? msg.method : 'request';
  if (method !== 'tools/call') return { tool: false, what: method, project: null, taskId: null };
  const name = typeof msg?.params?.name === 'string' ? msg.params.name : 'tools/call';
  const args = msg?.params?.arguments;
  const project = name === 'register_project' ? args?.name : args?.project;
  const taskId = args?.task_id;
  return {
    tool: true,
    what: name,
    project: typeof project === 'string' ? project : null,
    taskId: typeof taskId === 'number' && Number.isInteger(taskId) ? taskId : null,
  };
}

/** The project a call is for: the one it names, else the project of the task it names. */
function projectOf(call: { project: string | null; taskId: number | null }, domain: Domain): string | null {
  if (call.project || call.taskId === null) return call.project;
  try {
    return domain.projectNameOfTask(call.taskId);
  } catch {
    // The stamp is a courtesy; the call itself reports what is wrong with the database.
    return null;
  }
}

/** Stateless Streamable HTTP: a fresh server + transport per request. */
export function mcpHandler(domain: Domain, problems?: Problems) {
  return async (req: Request, res: Response) => {
    const call = callOf(req.body);
    // Connecting is none: the runner has each account do that every few minutes, to see whether it can.
    if (call.tool) problems?.noteClaudeCall(call.what, projectOf(call, domain));
    try {
      const server = createMcpServer(domain, problems);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      problems?.record({ level: 'error', source: 'claude', where: `MCP ${call.what}`, message: err.message, stack: err.stack, context: { project: call.project } });
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error.' }, id: null });
      }
    }
  };
}
