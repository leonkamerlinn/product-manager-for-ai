// The live feed of a run: the CLI's stream-json events turned into short entries for the task
// page. What the agent thought (Claude Code's summaries), said, and each tool call with its answer.
// Every text is cleaned of known secret shapes and cut to the feed's limits before it leaves the Mac.
import type { AgentEntryIn } from '../server/domain/types.ts';
import { mentionsSecretFile, namesSecretFile, redact } from './redact.ts';

export interface FeedState {
  /** A tool call's id → its tool's name, so its answer knows what it answers. */
  tools: Map<string, string>;
  /** The tool calls that read or print a secret file: their answers are not sent. */
  secret?: Set<string>;
}

const SECRET_NOT_SENT = '[a secret file: not sent]';

type Entry = Omit<AgentEntryIn, 'seq' | 'at'>;

const LIMIT = { thinking: 4096, text: 8192, summary: 4096, diff: 16 * 1024, result: 2048, resultLines: 40 } as const;
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
/** Tools whose summary is only a path or a pattern. */
const PATH_ONLY = new Set(['Read', 'Glob', 'Grep']);

/** Cut first (cleaning a megabyte is slow), then cleaned, then cut again: a blanked value can be longer than the secret. */
const clean = (text: string, max: number) => redact(text.slice(0, max)).slice(0, max);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const lines = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** What a tool call does, in a line: the command, the file, the pattern; the input as JSON for anything else. */
function summaryOf(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'Bash':
      return str(input.command);
    case 'Read':
      return str(input.file_path);
    case 'Glob':
      return str(input.pattern);
    case 'Grep':
      return `${str(input.pattern)}${input.path ? ` in ${str(input.path)}` : ''}`;
    case 'WebFetch':
      return str(input.url);
    case 'WebSearch':
      return str(input.query);
    case 'Task':
    case 'Agent':
      return str(input.description);
    default:
      return JSON.stringify(input);
  }
}

/** An edit as a unified diff: what went as `-` lines and what came as `+` lines, cut to the feed's limit. */
function editOf(id: string, name: string, input: Record<string, unknown>): Entry {
  const hunks: { old: string[]; new: string[] }[] = [];
  if (name === 'Write') hunks.push({ old: [], new: lines(str(input.content)) });
  else if (name === 'MultiEdit' && Array.isArray(input.edits))
    for (const e of input.edits as Record<string, unknown>[]) hunks.push({ old: lines(str(e?.old_string)), new: lines(str(e?.new_string)) });
  else if (name === 'NotebookEdit') hunks.push({ old: [], new: lines(str(input.new_source)) });
  else hunks.push({ old: lines(str(input.old_string)), new: lines(str(input.new_string)) });
  let diff = '';
  for (const [i, h] of hunks.entries()) {
    const text = [...(i > 0 ? ['@@'] : []), ...h.old.map((l) => `-${l}`), ...h.new.map((l) => `+${l}`)].join('\n');
    diff += (diff ? '\n' : '') + text;
    if (diff.length > LIMIT.diff) break;
  }
  const file = str(input.file_path) || str(input.notebook_path);
  return {
    kind: 'edit',
    data: {
      id,
      name,
      file,
      // A secret file's change is named, never shown.
      diff: namesSecretFile(file) ? '' : clean(diff, LIMIT.diff),
      added: hunks.reduce((n, h) => n + h.new.length, 0),
      removed: hunks.reduce((n, h) => n + h.old.length, 0),
    },
  };
}

/** A tool's answer as text (its first lines), and whether it held an image. */
function answerOf(content: unknown): { text: string; image: boolean } {
  if (typeof content === 'string') return { text: content, image: false };
  if (!Array.isArray(content)) return { text: '', image: false };
  const texts = content.filter((c) => c?.type === 'text').map((c) => str(c.text));
  const image = content.some((c) => c?.type === 'image');
  return { text: texts.join('\n') || (image ? '[image]' : ''), image };
}

/** The entries one event of the CLI's stream gives; none for events the feed does not show. */
export function entriesOf(event: Record<string, unknown>, state: FeedState): Entry[] {
  const content = (event.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return [];
  const out: Entry[] = [];
  if (event.type === 'assistant') {
    for (const block of content as Record<string, unknown>[]) {
      if (block?.type === 'thinking' && str(block.thinking).trim()) out.push({ kind: 'thinking', data: { text: clean(str(block.thinking), LIMIT.thinking) } });
      else if (block?.type === 'text' && str(block.text).trim()) out.push({ kind: 'text', data: { text: clean(str(block.text), LIMIT.text) } });
      else if (block?.type === 'tool_use') {
        const id = str(block.id);
        const name = str(block.name);
        const input = (typeof block.input === 'object' && block.input !== null ? block.input : {}) as Record<string, unknown>;
        state.tools.set(id, name);
        // The whole command and every field that names a path or a pattern: a cut summary could hide the file.
        const summary = summaryOf(name, input);
        const named = [summary, ...['file_path', 'path', 'notebook_path', 'glob', 'pattern'].map((k) => str(input[k]))];
        const secret = named.some((t) => t && namesSecretFile(t));
        if (secret) (state.secret ??= new Set()).add(id);
        // A call that names a secret file may carry what it writes there (a heredoc, an echo, a tool's
        // `content`): only its program, or the path it names, is shown. A read's or a search's summary
        // is its path or pattern, and stays.
        const path = ['file_path', 'path', 'notebook_path'].map((k) => str(input[k])).find(Boolean) ?? '';
        const shown = !secret || PATH_ONLY.has(name) ? summary : `${name === 'Bash' ? summary.trim().split(/\s+/)[0] : path} … (names a secret file: the rest is not sent)`;
        out.push(EDITS.has(name) ? editOf(id, name, input) : { kind: 'tool', data: { id, name, summary: clean(shown, LIMIT.summary) } });
      }
    }
  } else if (event.type === 'user') {
    for (const block of content as Record<string, unknown>[]) {
      if (block?.type !== 'tool_result') continue;
      const id = str(block.tool_use_id);
      const ok = block.is_error !== true;
      const answer = answerOf(block.content);
      const secret = state.secret?.has(id) || mentionsSecretFile(answer.text);
      const first = secret ? SECRET_NOT_SENT : lines(answer.text).slice(0, LIMIT.resultLines).join('\n');
      out.push({ kind: 'result', data: { id, ok, text: clean(first, LIMIT.result), image: answer.image } });
      // The hand-in gate answers submit_for_review: a refusal is its sentence.
      if (/__submit_for_review$/.test(state.tools.get(id) ?? '')) out.push({ kind: 'gate', data: { passed: ok, text: ok ? '' : clean(answer.text, LIMIT.result) } });
    }
  }
  return out;
}
