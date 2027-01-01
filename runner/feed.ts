// A run's feed for the Agents window: the CLI's stream-json events turned into entries. What the
// agent thought (Claude Code's summaries), said, and each tool call with its whole answer. Each text
// is bounded (ENTRY_MAX) so one runaway output cannot fill the disk; what a secret file holds is
// never written. Nothing here leaves the Mac.
import { suggestionOf } from './chat/suggest.ts';
import { mentionsSecretFile, namesSecretFile } from './secretFiles.ts';

/** The last five are a chat's: the owner's message, their answer to a question, what Plan desk says, a turn's end, and tasks the agent thinks are done. */
export type FeedKind = 'run' | 'thinking' | 'text' | 'tool' | 'edit' | 'result' | 'gate' | 'you' | 'ask' | 'note' | 'turn' | 'suggest';

/** One line of a feed file. `seq` counts from 1 within a run. */
export interface FeedEntry {
  seq: number;
  at: string;
  kind: FeedKind;
  data: Record<string, unknown>;
}

export interface FeedState {
  /** A tool call's id → its tool's name, so its answer knows what it answers. */
  tools: Map<string, string>;
  /** The tool calls that read or print a secret file: their answers are not written. */
  secret?: Set<string>;
}

const SECRET_NOT_SHOWN = '[a secret file: not shown]';

/** The most characters one entry's text keeps; past it the entry says `cut`. */
export const ENTRY_MAX = 512_000;

type Entry = Omit<FeedEntry, 'seq' | 'at'>;

const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
/** Tools whose summary is only a path or a pattern. */
const PATH_ONLY = new Set(['Read', 'Glob', 'Grep']);

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const lines = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** `data` with its text field bounded, and `cut: true` when it was. */
function bounded(data: Record<string, unknown>, field: string, text: string): Record<string, unknown> {
  if (text.length <= ENTRY_MAX) return { ...data, [field]: text };
  return { ...data, [field]: text.slice(0, ENTRY_MAX), cut: true };
}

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

/** What a feed shows of a tool call, and whether the call names a secret file. */
export function shownSummary(name: string, input: Record<string, unknown>): { summary: string; secret: boolean } {
  // The whole command and every field that names a path or a pattern: a cut summary could hide the file.
  const summary = summaryOf(name, input);
  const named = [summary, ...['file_path', 'path', 'notebook_path', 'glob', 'pattern'].map((k) => str(input[k]))];
  const secret = named.some((t) => t && namesSecretFile(t));
  // A call that names a secret file may carry what it writes there (a heredoc, an echo, a tool's
  // `content`): only its program, or the path it names, is shown. A read's or a search's summary
  // is its path or pattern, and stays.
  const path = ['file_path', 'path', 'notebook_path'].map((k) => str(input[k])).find(Boolean) ?? '';
  return { summary: !secret || PATH_ONLY.has(name) ? summary : `${name === 'Bash' ? summary.trim().split(/\s+/)[0] : path} … (names a secret file: the rest is not shown)`, secret };
}

/** An edit as a unified diff: what went as `-` lines and what came as `+` lines, within ENTRY_MAX. */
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
    if (diff.length > ENTRY_MAX) break;
  }
  const file = str(input.file_path) || str(input.notebook_path);
  const counts = { id, name, file, added: hunks.reduce((n, h) => n + h.new.length, 0), removed: hunks.reduce((n, h) => n + h.old.length, 0) };
  // A secret file's change is named, never shown.
  return { kind: 'edit', data: bounded(counts, 'diff', namesSecretFile(file) ? '' : diff) };
}

/** A tool's answer as text, and whether it held an image. */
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
      if (block?.type === 'thinking' && str(block.thinking).trim()) out.push({ kind: 'thinking', data: bounded({}, 'text', str(block.thinking)) });
      else if (block?.type === 'text' && str(block.text).trim()) out.push({ kind: 'text', data: bounded({}, 'text', str(block.text)) });
      else if (block?.type === 'tool_use') {
        const id = str(block.id);
        const name = str(block.name);
        const input = (typeof block.input === 'object' && block.input !== null ? block.input : {}) as Record<string, unknown>;
        state.tools.set(id, name);
        const suggested = suggestionOf(name, input);
        if (suggested) {
          out.push({ kind: 'suggest', data: { id, tasks: suggested } });
          continue;
        }
        const { summary, secret } = shownSummary(name, input);
        if (secret) (state.secret ??= new Set()).add(id);
        out.push(EDITS.has(name) ? editOf(id, name, input) : { kind: 'tool', data: bounded({ id, name }, 'summary', summary) });
      }
    }
  } else if (event.type === 'user') {
    for (const block of content as Record<string, unknown>[]) {
      if (block?.type !== 'tool_result') continue;
      const id = str(block.tool_use_id);
      const ok = block.is_error !== true;
      const answer = answerOf(block.content);
      const secret = state.secret?.has(id) || mentionsSecretFile(answer.text);
      out.push({ kind: 'result', data: bounded({ id, ok, image: answer.image }, 'text', secret ? SECRET_NOT_SHOWN : answer.text) });
      // The hand-in gate answers submit_for_review: a refusal is its sentence.
      if (/__submit_for_review$/.test(state.tools.get(id) ?? '')) out.push({ kind: 'gate', data: bounded({ passed: ok }, 'text', ok || secret ? '' : answer.text) });
    }
  }
  return out;
}

/** An entry as one line of a feed file. The three characters that end a line for Swift besides a line feed are written as escapes. */
export function feedLine(entry: FeedEntry): string {
  return `${JSON.stringify(entry).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
}
