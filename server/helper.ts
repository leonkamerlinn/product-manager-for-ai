// The in-app helper. It explains Claude's questions and drafts answers for the user.
// It only returns text to the browser: it has no write path and never talks to Claude Code's session.
import { readFileSync } from 'node:fs';
import { createOpenRouter, type OpenRouterProvider } from '@openrouter/ai-sdk-provider';
import { generateText, type FilePart, type TextPart } from 'ai';
import type { Domain } from './domain/tasks.ts';
import type { Status } from './domain/types.ts';
import { DomainError } from './domain/tasks.ts';
import { listPriceUsd, type HelperModel } from './helperModels.ts';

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

export interface HelperCall {
  prompt: string;
  images: HelperImage[];
  model: HelperModel;
  /** Aborted when the browser goes away or the user cancels. */
  signal: AbortSignal;
}

export interface HelperResult {
  text: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number; costEstimated: boolean };
}

/** Runs the model. Swappable so tests don't call a real model. */
export type HelperRunner = (call: HelperCall) => Promise<HelperResult>;

export const HELPER_SYSTEM_PROMPT = `You are the helper inside the user's product-management app.
Claude Code (a coding agent) wrote a plan for a software task and may have asked the user questions.
Your job: help the user understand the plan and the questions, and help them decide.
You cannot send anything to Claude Code. The user writes and sends the final answer themselves.
If the user's point would need the plan or the work changed, tell them how to tell Claude (the prompt says how, for the task's current status); you cannot change anything yourself.
Use plain, simple language and stay short. Do not invent facts about the codebase beyond the context; say when something is unclear.`;

/** What the task page offers right now to tell Claude something, in the page's own words. */
function howToTellClaude(status: Status): string {
  switch (status) {
    case 'waiting_for_me':
      return 'write a comment on the plan and press Request changes';
    case 'planning':
    case 'plan_accepted':
    case 'in_progress':
      return 'write it under Message Claude, press Add to message, then Send to Claude';
    case 'needs_review':
      return 'write what needs to change and press Request changes (or Send results to Claude when there are test steps)';
    default:
      return 'this task is finished, so add a new task for it';
  }
}

export function buildHelperPrompt(domain: Domain, taskId: number, req: HelperRequest): { prompt: string; images: HelperImage[] } {
  const view = domain.claudeView(taskId);
  const detail = domain.getTaskDetail(taskId);
  const open = detail.revisions.find((r) => r.state === 'open') ?? detail.revisions.at(-1);
  const question = req.questionId ? open?.questions.find((q) => q.id === req.questionId) : undefined;
  if (req.questionId && !question) throw new DomainError('not_found', 'That question is not part of the current plan.');
  if (!question) {
    if (!open) throw new DomainError('invalid_input', 'There is no plan yet.');
    if (req.mode === 'suggest') throw new DomainError('invalid_input', 'Suggest an answer needs a question.');
  }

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

  parts.push(`How the user can tell Claude something now: ${howToTellClaude(detail.task.status)}.`);

  const qLabel = question ? `Q${question.idx} ("${question.text}")` : `plan revision ${open!.number}`;
  if (req.history?.length) {
    parts.push(
      '<conversation_so_far>\n' +
        req.history.map((h) => `${h.role === 'user' ? 'User' : 'Helper'}: ${h.text}`).join('\n\n') +
        '\n</conversation_so_far>',
    );
  }

  if (req.mode === 'explain' && !question) {
    parts.push(
      `Explain ${qLabel} in plain words: what Claude will change and in what order, what the user will notice when it is done, and any risks or open points worth ${
        detail.task.status === 'waiting_for_me' ? 'asking Claude about before accepting' : 'raising with Claude'
      }. Under 250 words.`,
    );
  } else if (req.mode === 'explain') {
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

/** Thrown when the helper can't run at all (no key). The UI shows the message as is. */
export class HelperUnavailableError extends Error {}

export const MAX_HELPER_IMAGES = 8;
export const MAX_HELPER_IMAGE_BYTES = 4 * 1024 * 1024;
export const HELPER_TIMEOUT_MS = 120_000;

/** The task's screenshots as image parts, within the count and size caps. Missing files are skipped. */
export function imageParts(images: HelperImage[]): FilePart[] {
  const parts: FilePart[] = [];
  for (const img of images.slice(0, MAX_HELPER_IMAGES)) {
    try {
      const data = readFileSync(img.path);
      if (data.length <= MAX_HELPER_IMAGE_BYTES) parts.push({ type: 'file', data, mediaType: img.mime });
    } catch {
      // missing on disk: the text context still lists it
    }
  }
  return parts;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asCost = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** OpenRouter's own cost for the call (`usage: { include: true }`), else the list-price estimate. */
export function callUsage(
  model: HelperModel,
  usage: { inputTokens?: number; outputTokens?: number; raw?: unknown },
  providerMetadata: unknown,
): NonNullable<HelperResult['usage']> {
  const or = isRecord(providerMetadata) ? providerMetadata.openrouter : undefined;
  const orUsage = isRecord(or) ? or.usage : undefined;
  const reported = asCost(isRecord(orUsage) ? orUsage.cost : undefined) ?? asCost(isRecord(usage.raw) ? usage.raw.cost : undefined);
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    costUsd: reported ?? listPriceUsd(model, inputTokens, outputTokens),
    costEstimated: reported === null,
  };
}

/**
 * The helper through OpenRouter. The provider is created on the first call, never at startup,
 * so the server runs without OPENROUTER_API_KEY and the helper says what is missing.
 * `fetch` is for tests.
 */
export function openRouterHelper(
  opts: { apiKey?: () => string | undefined; fetch?: typeof fetch } = {},
): HelperRunner {
  const readKey = opts.apiKey ?? (() => process.env.OPENROUTER_API_KEY);
  let provider: { apiKey: string; or: OpenRouterProvider } | null = null;

  return async ({ prompt, images, model, signal }) => {
    const apiKey = readKey()?.trim();
    if (!apiKey) {
      throw new HelperUnavailableError('The helper is not set up: OPENROUTER_API_KEY is missing on the server.');
    }
    if (provider?.apiKey !== apiKey) {
      provider = { apiKey, or: createOpenRouter({ apiKey, appName: 'Plan desk', fetch: opts.fetch }) };
    }
    const content: (TextPart | FilePart)[] = [{ type: 'text', text: prompt }, ...imageParts(images)];
    const result = await generateText({
      model: provider.or.chat(model.openRouterId, { usage: { include: true } }),
      instructions: HELPER_SYSTEM_PROMPT,
      messages: [{ role: 'user', content }],
      abortSignal: signal,
      timeout: HELPER_TIMEOUT_MS,
      maxRetries: 1,
      maxOutputTokens: 2000,
    });
    const text = result.text.trim();
    if (!text) throw new Error(`${model.label} returned an empty reply.`);
    return { text, usage: callUsage(model, result.usage, result.providerMetadata) };
  };
}
