// The in-app helper. It explains Claude's questions and drafts answers for the user.
// It only returns text to the browser: it has no write path and never talks to Claude Code's session.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Domain } from './domain/tasks.ts';
import { DomainError } from './domain/tasks.ts';

export type HelperMode = 'explain' | 'suggest' | 'ask';

export interface HelperRequest {
  mode: HelperMode;
  questionId?: number;
  message?: string;
  history?: { role: 'user' | 'helper'; text: string }[];
}

export interface HelperImage {
  mime: string;
  path: string;
}

/** Runs the model. Swappable so tests don't call a real model. */
export type HelperRunner = (prompt: string, images: HelperImage[]) => Promise<string>;

export const HELPER_SYSTEM_PROMPT = `You are the helper inside the user's product-management app.
Claude Code (a coding agent) wrote a plan for a software task and asked the user questions.
Your job: help the user understand the plan and the questions, and help them decide.
You cannot send anything to Claude Code. The user writes and sends the final answer themselves.
Use plain, simple language and stay short. Do not invent facts about the codebase beyond the context; say when something is unclear.`;

export function buildHelperPrompt(domain: Domain, taskId: number, req: HelperRequest): { prompt: string; images: HelperImage[] } {
  const view = domain.claudeView(taskId);
  const detail = domain.getTaskDetail(taskId);
  const open = detail.revisions.find((r) => r.state === 'open') ?? detail.revisions.at(-1);
  const question = req.questionId ? open?.questions.find((q) => q.id === req.questionId) : undefined;
  if (req.questionId && !question) throw new DomainError('not_found', 'That question is not part of the current plan.');

  const parts: string[] = [];
  parts.push('Below is the task exactly as Claude Code sees it.\n\n<task_context>\n' + view.text + '\n</task_context>');

  const drafts = (open?.questions ?? [])
    .filter((q) => q.answer && !q.answer.sent_message_id)
    .map((q) => `Q${q.idx}: ${q.answer!.text}`);
  const draftComments = detail.comments.filter((c) => !c.sent_message_id).map((c) => `- ${c.body}`);
  if (drafts.length || draftComments.length) {
    parts.push(
      '<user_drafts_not_sent>\n' +
        (drafts.length ? `Draft answers:\n${drafts.join('\n')}\n` : '') +
        (draftComments.length ? `Draft comments:\n${draftComments.join('\n')}\n` : '') +
        '</user_drafts_not_sent>',
    );
  }

  const qLabel = question ? `Q${question.idx} ("${question.text}")` : 'the plan';
  if (req.history?.length) {
    parts.push(
      '<conversation_so_far>\n' +
        req.history.map((h) => `${h.role === 'user' ? 'User' : 'Helper'}: ${h.text}`).join('\n\n') +
        '\n</conversation_so_far>',
    );
  }

  if (req.mode === 'explain') {
    parts.push(
      `Explain ${qLabel} in plain words: what is being decided, why it matters for this task, what each option means in practice, and what you would weigh. Under 200 words.`,
    );
  } else if (req.mode === 'suggest') {
    parts.push(
      `Draft an answer the user could send for ${qLabel}. Write it in the user's voice, short and specific. Reply in exactly this format:\nANSWER:\n<the answer text>\n\nWHY:\n<one to three sentences>`,
    );
  } else {
    const msg = (req.message ?? '').trim();
    if (!msg) throw new DomainError('invalid_input', 'Type a question for the helper.');
    parts.push(`The user asks about ${qLabel}:\n${msg}`);
  }

  return { prompt: parts.join('\n\n'), images: view.images.map((i) => ({ mime: i.mime, path: i.path })) };
}

export function parseSuggestion(text: string): { answer: string | null; why: string | null } {
  const m = text.match(/ANSWER:\s*([\s\S]*?)(?:\n\s*WHY:\s*([\s\S]*))?$/);
  if (!m) return { answer: null, why: null };
  return { answer: m[1].trim() || null, why: m[2]?.trim() || null };
}

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

/** Runs `claude -p` headless: safe mode (no plugins, hooks, CLAUDE.md, MCP servers), no tools. */
export const claudeCliHelper: HelperRunner = (prompt, images) =>
  new Promise((resolvePromise, reject) => {
    const cwd = mkdtempSync(join(tmpdir(), 'pm-helper-'));
    const args = [
      '-p',
      '--safe-mode',
      '--tools',
      '',
      '--no-session-persistence',
      '--system-prompt',
      HELPER_SYSTEM_PROMPT,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    ];
    if (process.env.PM_HELPER_MODEL) args.push('--model', process.env.PM_HELPER_MODEL);

    const content: unknown[] = [{ type: 'text', text: prompt }];
    for (const img of images.slice(0, 8)) {
      try {
        const data = readFileSync(img.path);
        if (data.length <= MAX_INLINE_IMAGE_BYTES) {
          content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: data.toString('base64') } });
        }
      } catch {
        // image missing on disk: the text context still lists it
      }
    }

    const child = spawn(process.env.PM_CLAUDE_BIN || 'claude', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const cleanup = () => rmSync(cwd, { recursive: true, force: true });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('The helper took longer than 120 seconds.'));
    }, 120_000);

    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      cleanup();
      reject(new Error(`Could not start the claude CLI: ${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanup();
      const result = stdout
        .split('\n')
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .find((e) => e?.type === 'result');
      if (result && !result.is_error && typeof result.result === 'string') return resolvePromise(result.result.trim());
      const detail = result?.result || stderr.trim().split('\n').slice(-3).join(' ') || `exit code ${code}`;
      reject(new Error(`The helper failed: ${detail}`));
    });

    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n');
  });
