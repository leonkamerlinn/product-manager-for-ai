// Builds every text Claude receives. The UI previews use these same functions,
// so what the user sees is byte-for-byte what MCP returns.
import { createHash } from 'node:crypto';
import type { Attachment, GitContext, Message, MessageKind, RevisionDetail, Status, TaskDetail } from './types.ts';

export const BEGIN_MSG = '----- BEGIN MESSAGE FROM USER -----';
export const END_MSG = '----- END MESSAGE FROM USER -----';

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text.replace(/\n/g, `\n${pad}`);
}

export interface QA {
  idx: number;
  text: string;
  answer: string | null;
}

export interface MessageParts {
  revisionNumber: number | null;
  qa: QA[];
  comments: string[];
}

function renderQA(qa: QA[]): string {
  return qa
    .filter((q) => q.answer)
    .map((q) => `Q${q.idx}. ${q.text}\n   Answer: ${indent(q.answer!, 3)}`)
    .join('\n\n');
}

function renderNumbered(items: string[]): string {
  return items.map((c, i) => `${i + 1}. ${indent(c, 3)}`).join('\n\n');
}

export function renderMessage(kind: MessageKind, parts: MessageParts): string {
  const answered = parts.qa.filter((q) => q.answer);
  const unanswered = parts.qa.filter((q) => !q.answer);
  const out: string[] = [];

  if (kind === 'revise') {
    out.push(`Feedback on plan revision ${parts.revisionNumber}: please revise the plan.`);
    out.push('Submit the revised plan with submit_plan and describe what changed in `changes`.');
    if (answered.length) out.push(`## Answers to your questions\n\n${renderQA(answered)}`);
    if (parts.comments.length) out.push(`## Comments\n\n${renderNumbered(parts.comments)}`);
    if (unanswered.length) {
      out.push(`## Not answered yet\n\n${unanswered.map((q) => `- Q${q.idx}. ${q.text}`).join('\n')}`);
    }
  } else if (kind === 'accept') {
    out.push(`Plan revision ${parts.revisionNumber} is ACCEPTED. You may now call start_implementation.`);
    if (answered.length) out.push(`## Answers to your questions\n\n${renderQA(answered)}`);
    if (parts.comments.length) out.push(`## Notes\n\n${renderNumbered(parts.comments)}`);
  } else {
    out.push('Review of your implementation: changes requested.');
    out.push(
      'Next: plan these changes as a new revision with submit_plan and wait for acceptance before implementing them.',
    );
    if (parts.comments.length) out.push(`## Comments\n\n${renderNumbered(parts.comments)}`);
  }
  return out.join('\n\n');
}

export function wrapMessage(m: Message): string {
  return `${BEGIN_MSG}\n${m.body}\n${END_MSG}`;
}

export interface NextStepInput {
  status: Status;
  released: boolean;
  revisionCount: number;
  latestRevisionNumber: number | null;
  hasUnreadMessages: boolean;
  nextQuestionNumber: number;
}

export function nextStepFor(s: NextStepInput): string {
  const rev = s.latestRevisionNumber;
  switch (s.status) {
    case 'draft':
      return s.released
        ? 'Queued for you. Call claim_task, investigate, then submit_plan with your plan and questions.'
        : 'Not released by the user yet. Do not work on it.';
    case 'planning': {
      const numbering = ` New questions will be numbered from Q${s.nextQuestionNumber}.`;
      if (s.hasUnreadMessages) return 'The user sent feedback. Call get_task to read it, then submit a revised plan.';
      if (s.revisionCount === 0) return 'Claimed. Investigate, then call submit_plan with your plan and questions.';
      return 'The user requested changes (see their latest message). Call submit_plan with a revised plan and describe what changed in `changes`.' + numbering;
    }
    case 'waiting_for_me':
      return `Plan revision ${rev} is waiting for the user. Do not change it and do not implement it. Work on another task meanwhile.`;
    case 'plan_accepted':
      return `Plan revision ${rev} was accepted. Call start_implementation to get the brief and begin.`;
    case 'in_progress':
      return 'Implement the accepted plan. Use report_progress for milestones and submit_for_review when done. If the plan must change, call submit_plan with a new revision and stop implementing until it is accepted.';
    case 'needs_review':
      return 'Waiting for the user to test your work. Do not change anything.';
    case 'done':
      return 'Done. Nothing to do.';
    case 'closed':
      return 'Closed by the user. Do not work on it.';
  }
}

const REVISION_STATE_LABEL: Record<string, string> = {
  open: 'waiting for the user',
  accepted: 'ACCEPTED',
  changes_requested: 'changes requested',
  superseded: 'superseded',
};

function renderQuestions(rev: RevisionDetail): string {
  if (!rev.questions.length) return '(no questions)';
  return rev.questions
    .map((q) => {
      const lines = [`Q${q.idx}. ${q.text}`];
      if (q.options.length) lines.push(`   Options: ${q.options.join(' | ')}`);
      if (q.recommendation) lines.push(`   Your recommendation: ${q.recommendation}`);
      return lines.join('\n');
    })
    .join('\n');
}

function renderRevision(rev: RevisionDetail): string {
  const parts = [`### Plan revision ${rev.number} (${REVISION_STATE_LABEL[rev.state]}), ${rev.created_at}`];
  if (rev.changes) parts.push(`#### What changed\n\n${rev.changes}`);
  parts.push(`#### Plan\n\n${rev.plan}`);
  parts.push(`#### Your questions\n\n${renderQuestions(rev)}`);
  return parts.join('\n\n');
}

/** The Git context as Claude reported it, or null when it reported none. */
export function renderGit(git: GitContext | null): string | null {
  if (!git) return null;
  const lines = [
    git.branch && `- Branch: ${git.branch}`,
    git.worktree_path && `- Worktree: ${git.worktree_path}`,
    git.pr_url && `- Pull request: ${git.pr_url}`,
    git.commit_sha && `- Commit: ${git.commit_sha}`,
  ].filter(Boolean);
  return lines.length ? `## Git (as you reported it, ${git.updated_at})\n\n${lines.join('\n')}` : null;
}

export function renderClaudeView(detail: TaskDetail, imagePath: (a: Attachment) => string, nextStep: string): string {
  const { task, project } = detail;
  const out: string[] = [];
  out.push(`# Task #${task.id} [${task.kind}] ${task.title}`);
  out.push(`Project: ${project.name}\nStatus: ${task.status}${detail.tags.length ? `\nTags: ${detail.tags.join(', ')}` : ''}`);
  if (detail.closed) out.push(detail.closed.reason ? `Closed by the user: ${detail.closed.reason}` : 'Closed by the user.');
  out.push(`## Description\n\n${task.body.trim() || '(no description)'}`);
  const git = renderGit(detail.git);
  if (git) out.push(git);

  if (detail.attachments.length) {
    const lines = detail.attachments.map((a) => `- ${a.filename} (${a.mime}): ${imagePath(a)}`);
    out.push(
      `## Images (${detail.attachments.length})\n\nAttached inline after this text. Originals on disk (open with Read if needed):\n${lines.join('\n')}`,
    );
  }

  type Item = { at: string; order: number; text: string };
  const items: Item[] = [];
  for (const rev of detail.revisions) items.push({ at: rev.created_at, order: 0, text: renderRevision(rev) });
  for (const m of detail.messages) {
    const rev = detail.revisions.find((r) => r.id === m.revision_id);
    const about = rev ? `, about revision ${rev.number}` : '';
    items.push({ at: m.created_at, order: 1, text: `### Message from the user (${m.kind}${about}), ${m.created_at}\n\n${wrapMessage(m)}` });
  }
  for (const p of detail.progress) {
    const label = p.kind === 'review_summary' ? 'Your review summary' : 'Your progress note';
    items.push({ at: p.created_at, order: 2, text: `### ${label}, ${p.created_at}\n\n${p.text}` });
  }
  items.sort((a, b) => (a.at === b.at ? a.order - b.order : a.at < b.at ? -1 : 1));

  out.push(`## History (oldest first)\n\n${items.length ? items.map((i) => i.text).join('\n\n') : '(nothing yet)'}`);
  out.push(`## Next step\n\n${nextStep}`);
  return out.join('\n\n');
}

export function renderBrief(detail: TaskDetail, accepted: RevisionDetail, acceptMessage: Message | undefined): string {
  const { task, project } = detail;
  const out: string[] = [];
  out.push(`# Implementation brief: Task #${task.id} [${task.kind}] ${task.title}`);
  out.push(
    `Project: ${project.name}\nAccepted plan: revision ${accepted.number}. Implement exactly this plan. If it must change, call submit_plan with a new revision and stop until the user accepts it.`,
  );
  out.push(`## Task description\n\n${task.body.trim() || '(no description)'}`);
  const git = renderGit(detail.git);
  if (git) out.push(git);
  out.push(`## Accepted plan\n\n${accepted.plan}`);

  const qa = detail.revisions
    .filter((r) => r.questions.some((q) => q.answer?.sent_message_id))
    .map((r) => {
      const lines = r.questions
        .filter((q) => q.answer?.sent_message_id)
        .map((q) => `Q${q.idx}. ${q.text}\n   Answer: ${indent(q.answer!.text, 3)}`);
      return `### Revision ${r.number}\n\n${lines.join('\n\n')}`;
    });
  out.push(`## Questions and the user's answers\n\n${qa.length ? qa.join('\n\n') : '(no questions were asked)'}`);
  if (acceptMessage) out.push(`## The user's acceptance message (verbatim)\n\n${wrapMessage(acceptMessage)}`);
  if (detail.attachments.length) out.push('Screenshots and the full history are available with get_task.');
  out.push(
    'Tell the user where your work is: pass `branch` (and `worktree_path` if you use a worktree) to start_implementation or report_progress, and `commit_sha` and `pr_url` once they exist. When finished, call submit_for_review with a short summary of what changed and how to test it.',
  );
  return out.join('\n\n');
}
