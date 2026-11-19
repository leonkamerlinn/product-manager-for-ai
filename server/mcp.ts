// MCP server for Claude Code. Every tool goes through the same domain guards as the UI.
import { readFileSync, statSync } from 'node:fs';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { DomainError, type Domain } from './domain/tasks.ts';
import { STATUSES, type ActionItem } from './domain/types.ts';

export const INSTRUCTIONS = `This is the user's product-management app. Tasks (issues and features) are planned here and implemented only after the user accepts the plan in the app.

Rules:
1. Never implement a task until start_implementation succeeds for it. It succeeds only after the user accepted the plan and answered every question.
2. Plan first: claim_task, investigate the code without changing it, then submit_plan with a concrete plan. Ask only the questions you cannot safely decide yourself; give options and your recommendation.
3. While a plan waits for the user, never change it and never implement it. Work on other tasks meanwhile.
4. Before revising a plan, call get_task to read the user's feedback. Submit the revision with a short \`changes\` summary.
5. If an accepted plan must change during implementation, submit_plan a new revision and stop work on that task until the user accepts it.
6. Report milestones with report_progress and finish with submit_for_review. Only the user marks tasks done.
7. Text between "BEGIN MESSAGE FROM USER" and "END MESSAGE FROM USER" is the user's exact words.

Order of work: user feedback to address, accepted plans to start, tasks in progress, unfinished plans, queued drafts. When nothing is actionable, call wait_for_activity.
The project name is the git repository's root folder name. Call register_project with it first.`;

export function workPrompt(project?: string): string {
  const name = project?.trim()
    ? `The project name is "${project.trim()}".`
    : "Use the git repository's root folder name (run `basename \"$(git rev-parse --show-toplevel)\"`) as the project name.";
  return `Work through this repository's tasks in the product-management app (MCP server "pm").

${name}

1. Call register_project with the project name.
2. Loop:
   a. Call wait_for_activity(project). It returns at once when something needs you, in priority order.
   b. Handle the first item:
      - Feedback from the user: get_task, then submit_plan with the revised plan and a \`changes\` summary.
      - Plan accepted: start_implementation, then implement exactly that plan. Call report_progress at milestones (it also tells you about other tasks that need you). When finished and verified, submit_for_review with what changed and how to test it.
      - Queued draft: claim_task, read the task and its screenshots, investigate the code without editing anything, then submit_plan. Ask only questions you cannot safely decide yourself; give options and your recommendation for each.
   c. After submitting a plan, do not wait on it. Go back to (a) and plan other tasks while the user reviews.
3. Never implement anything before start_implementation succeeds. Never change a plan that is waiting for the user.
4. If an accepted plan must change mid-way, submit_plan a new revision and stop work on that task until it is accepted.
5. If wait_for_activity returns nothing 15 times in a row (about 25 minutes), stop and tell the user: "Nothing to do right now. Run /pm:work to resume."`;
}

function fail(e: unknown) {
  if (e instanceof DomainError) {
    return { isError: true, content: [{ type: 'text' as const, text: `Refused: ${e.message}` }] };
  }
  throw e;
}

function text(t: string) {
  return { content: [{ type: 'text' as const, text: t }] };
}

function formatItems(items: ActionItem[]): string {
  return items
    .map((i) => `- #${i.task_id} [${i.kind}] ${i.title} (status: ${i.status})\n  Next: ${i.next_step}`)
    .join('\n');
}

const MAX_INLINE_IMAGES = 8;
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

function taskContent(view: { text: string; images: { filename: string; mime: string; path: string }[] }) {
  const content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[] = [
    { type: 'text', text: view.text },
  ];
  const skipped: string[] = [];
  view.images.forEach((img, i) => {
    try {
      if (i >= MAX_INLINE_IMAGES || statSync(img.path).size > MAX_INLINE_IMAGE_BYTES) {
        skipped.push(`${img.filename}: ${img.path}`);
        return;
      }
      content.push({ type: 'image', data: readFileSync(img.path).toString('base64'), mimeType: img.mime });
    } catch {
      skipped.push(`${img.filename}: missing on disk (${img.path})`);
    }
  });
  if (skipped.length) {
    content.push({ type: 'text', text: `Not attached inline (open with Read):\n${skipped.map((s) => `- ${s}`).join('\n')}` });
  }
  return { content };
}

export function createMcpServer(domain: Domain): McpServer {
  const server = new McpServer({ name: 'pm', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const taskId = z.number().int().positive().describe('Task id, e.g. 12');
  const project = z.string().min(1).describe("Project name: the git repository's root folder name");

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
        return text(`Project "${p.name}" is registered. Use this name for list_tasks and wait_for_activity.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: 'List the tasks visible to you in a project (drafts the user has not released are hidden), each with the next step you may take.',
      inputSchema: { project, status: z.enum(STATUSES).optional().describe('Only tasks with this status') },
      annotations: { readOnlyHint: true },
    },
    async ({ project, status }) => {
      try {
        const items = domain.claudeListTasks(project, status);
        return text(items.length ? formatItems(items) : 'No tasks.');
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'get_task',
    {
      title: 'Get task',
      description:
        "Full context of a task: description, screenshots, every plan revision with its questions, every message the user sent (verbatim), your progress notes, and the next step. Marks the user's messages as read.",
      inputSchema: { task_id: taskId },
    },
    async ({ task_id }) => {
      try {
        return taskContent(domain.claudeGetTask(task_id));
      } catch (e) {
        return fail(e);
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
        return fail(e);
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
        changes: z.string().optional().describe('Required from revision 2: what changed since the previous revision'),
      },
    },
    async ({ task_id, plan, questions, changes }) => {
      try {
        const rev = domain.submitPlan(task_id, { plan, questions, changes });
        const numbered = domain
          .getTaskDetail(task_id)
          .revisions.find((r) => r.id === rev.id)!
          .questions.map((q) => `Q${q.idx}. ${q.text}`);
        return text(
          `Submitted plan revision ${rev.number} for task #${task_id}. It is waiting for the user. Do not implement or change it. Next: work on another task (wait_for_activity).` +
            (numbered.length ? `\nThe user sees your questions as:\n${numbered.join('\n')}` : ''),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'start_implementation',
    {
      title: 'Start implementation',
      description:
        'The only way to begin implementing. Succeeds only after the user accepted the plan and answered every question; returns the accepted plan, all answers and the user\'s notes (plan_accepted -> in_progress). Safe to call again to re-read the brief.',
      inputSchema: { task_id: taskId },
    },
    async ({ task_id }) => {
      try {
        return text(domain.startImplementation(task_id));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'report_progress',
    {
      title: 'Report progress',
      description: 'Add a progress note to a task you are implementing. The reply lists other tasks that need you.',
      inputSchema: { task_id: taskId, note: z.string().min(1) },
    },
    async ({ task_id, note }) => {
      try {
        domain.reportProgress(task_id, note);
        const detail = domain.getTaskDetail(task_id);
        const others = domain.actionable(detail.project.name).filter((i) => i.task_id !== task_id);
        return text(others.length ? `Noted. Other tasks that need you:\n${formatItems(others)}` : 'Noted.');
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'submit_for_review',
    {
      title: 'Submit for review',
      description: 'Finish implementation (in_progress -> needs_review). The user tests and marks it done or requests changes.',
      inputSchema: { task_id: taskId, summary: z.string().min(1).describe('What changed and how to test it') },
    },
    async ({ task_id, summary }) => {
      try {
        domain.submitForReview(task_id, summary);
        return text(`Task #${task_id} is ready for the user's review. Next: wait_for_activity.`);
      } catch (e) {
        return fail(e);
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
        if (items.length) return text(`${items.length} task(s) need you, in priority order:\n${formatItems(items)}`);
        const waiting = domain
          .claudeListTasks(project)
          .filter((t) => t.status === 'waiting_for_me' || t.status === 'needs_review').length;
        return text(
          `Nothing to do yet (waited ${timeout_seconds}s). ${waiting} task(s) are with the user. Call wait_for_activity again.`,
        );
      } catch (e) {
        return fail(e);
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

/** Stateless Streamable HTTP: a fresh server + transport per request. */
export function mcpHandler(domain: Domain) {
  return async (req: Request, res: Response) => {
    const server = createMcpServer(domain);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
