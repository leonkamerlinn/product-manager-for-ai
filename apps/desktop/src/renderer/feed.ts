// The runner's feed as a conversation: messages, what the agent said, and its steps in groups.
import { nameOf } from '../../../../web/src/builders.ts';
import type { FeedEntry } from '../shared/bridge.ts';
import { stepWords } from '../shared/steps.ts';
import type { ClosedTask } from './closed.ts';

export type StepIcon = 'thought' | 'read' | 'find' | 'run' | 'edit' | 'web' | 'ask' | 'tool';

export interface Step {
  key: number;
  icon: StepIcon;
  words: string;
  /** What it was done to, on one line. */
  subject: string;
  /** All of it, when a line does not hold it. */
  whole?: string;
  /** The answer, when there is one to read. */
  out?: string;
  cut?: boolean;
  failed: boolean;
  /** It has no answer yet. */
  open: boolean;
  /** The file it changed. */
  file?: string;
  added?: number;
  removed?: number;
}

export type Block =
  | { kind: 'you'; key: number; text: string; images: string[]; n: number | null }
  | { kind: 'text'; key: number; text: string }
  | { kind: 'steps'; key: number; steps: Step[] }
  | { kind: 'note'; key: number; text: string; wrong: boolean; /** What an undo itself can be undone to. */ n: number | null; /** What the owner can run, after the text. */ command?: string }
  /** What the agent closed. `reopened`: those the owner took back since. */
  | { kind: 'closed'; key: number; tasks: ClosedTask[]; reopened: number[] };

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const number = (v: unknown) => (typeof v === 'number' ? v : undefined);
const numbers = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : []);
const closed = (v: unknown): ClosedTask[] =>
  Array.isArray(v)
    ? (v as Partial<ClosedTask>[]).flatMap((t) =>
        typeof t?.id === 'number'
          ? [{ id: t.id, title: text(t.title), project: text(t.project), why: text(t.why), status: t.status === 'done' || t.status === 'closed' ? t.status : null, refused: text(t.refused) || null, waiting: numbers(t.waiting) }]
          : [],
      )
    : [];

/** What a step is called while it goes on, when it is done, and when it was cut short. */
type Words = [doing: string, done: string, begun: string];
const of = (verb: string, doing: string, done: string): Words => [doing, done, `Began to ${verb}`];
const WORDS: Record<string, [StepIcon, Words]> = {
  Bash: ['run', of('run', 'Running', 'Ran')],
  BashOutput: ['run', of('look at what it runs', 'Looking at what it runs', 'Looked at what it runs')],
  Read: ['read', of('read', 'Reading', 'Read')],
  Grep: ['find', of('search for', 'Searching for', 'Searched for')],
  Glob: ['find', of('look for files like', 'Looking for files like', 'Looked for files like')],
  Skill: ['read', of('read the skill', 'Reading the skill', 'Read the skill')],
  WebFetch: ['web', of('open', 'Opening', 'Opened')],
  WebSearch: ['web', of('search the web for', 'Searching the web for', 'Searched the web for')],
  Task: ['tool', of('ask a helper to', 'A helper is asked to', 'Asked a helper to')],
  Agent: ['tool', of('ask a helper to', 'A helper is asked to', 'Asked a helper to')],
};
const WRITE = of('write', 'Writing', 'Wrote');
const EDIT = of('edit', 'Editing', 'Edited');
/** Tools whose input says nothing to a person. */
const SILENT: Record<string, Words> = {
  TodoWrite: of('update its list of steps', 'Updating its list of steps', 'Updated its list of steps'),
  AskUserQuestion: ['Asking you', 'Asked you', 'Asked you'],
  // The card after it says which.
  'mcp__plandesk-chat__close_tasks': of('close tasks', 'Closing tasks', 'Closed tasks'),
  ToolSearch: of('look for a tool', 'Looking for a tool', 'Looked for a tool'),
};

/** A tool's input is told as JSON when it is none of the usual ones. Of one text, that text says it. */
function plainInput(summary: string): string {
  if (!summary.startsWith('{')) return summary;
  try {
    const values = Object.values(JSON.parse(summary) as object);
    return values.length === 1 && typeof values[0] === 'string' ? values[0] : summary;
  } catch {
    return summary;
  }
}

function toolStep(key: number, name: string, summary: string, short: (path: string) => string): { step: Step; words: Words } {
  const base = { key, failed: false, open: true };
  if (Object.hasOwn(SILENT, name)) return { step: { ...base, icon: 'tool', words: SILENT[name][0], subject: '' }, words: SILENT[name] };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const named = mcp ? `${mcp[1]} ${mcp[2]}` : name;
  const [icon, words] = Object.hasOwn(WORDS, name) ? WORDS[name] : (['tool', of(`use ${named}`, `Using ${named}`, `Used ${named}`)] as const);
  const said = icon === 'read' ? short(plainInput(summary)) : icon === 'run' ? summary : plainInput(summary);
  const subject = said.split(/\s+/).filter(Boolean).join(' ');
  return { step: { ...base, icon, words: words[0], subject: subject.slice(0, 400), ...(subject === said && said.length <= 90 ? {} : { whole: said }) }, words };
}

/** `root`: the folder the agent works in; paths inside are shown without it. */
export function blocksOf(feed: FeedEntry[], root: string | null): Block[] {
  const blocks: Block[] = [];
  /** The steps without an answer yet, by the tool's own number. */
  const open = new Map<string, { step: Step; words: Words }>();
  const short = (path: string) => (root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);
  const step = (s: Step) => {
    const last = blocks.at(-1);
    if (last?.kind === 'steps') last.steps.push(s);
    else blocks.push({ kind: 'steps', key: s.key, steps: [s] });
  };
  const begin = (id: string, s: { step: Step; words: Words }) => {
    step(s.step);
    open.set(id, s);
  };
  const end = (id: string, how: 1 | 2): Step | undefined => {
    const s = open.get(id);
    if (!s) return undefined;
    open.delete(id);
    s.step.open = false;
    s.step.words = s.words[how];
    return s.step;
  };
  const note = (key: number, said: string, wrong = false, n: number | null = null) => said && blocks.push({ kind: 'note', key, text: said, wrong, n });

  for (const { seq: key, kind, data } of feed) {
    switch (kind) {
      case 'you':
        blocks.push({ kind: 'you', key, text: text(data.text), images: Array.isArray(data.images) ? (data.images as string[]) : [], n: number(data.n) ?? null });
        break;
      case 'text':
        blocks.push({ kind: 'text', key, text: text(data.text) });
        break;
      case 'thinking':
        step({ key, icon: 'thought', words: 'Thought', subject: '', out: text(data.text), failed: false, open: false });
        break;
      case 'tool':
        begin(text(data.id), toolStep(key, text(data.name), text(data.summary), short));
        break;
      case 'edit': {
        const file = short(text(data.file));
        const words = data.name === 'Write' ? WRITE : EDIT;
        begin(text(data.id), { step: { key, icon: 'edit', words: words[0], subject: file, file, added: number(data.added), removed: number(data.removed), failed: false, open: true }, words });
        break;
      }
      case 'result': {
        const asked = end(text(data.id), 1);
        if (!asked) break;
        asked.failed = data.ok === false;
        // What a write says when it went well is known already.
        if (asked.icon !== 'edit' || asked.failed) asked.out = text(data.text);
        if (data.cut) asked.cut = true;
        break;
      }
      case 'ask': {
        const said = text(data.message);
        const subject = text(data.summary).split(/\s+/).join(' ').slice(0, 400);
        if (data.tool === 'AskUserQuestion') step({ key, icon: 'ask', words: data.allowed ? 'You answered' : 'You did not answer', subject: said, failed: false, open: false });
        else step({ key, icon: 'ask', words: data.allowed ? 'You allowed' : 'You did not allow', subject, ...(said ? { out: said } : {}), failed: false, open: false });
        break;
      }
      case 'note': {
        const [said, command] = [text(data.text), text(data.command)];
        for (const card of blocks) if (card.kind === 'closed') card.reopened.push(...numbers(data.reopened));
        if (command && said.endsWith(command)) blocks.push({ kind: 'note', key, text: said.slice(0, -command.length).trim(), wrong: false, n: null, command });
        else note(key, said, false, number(data.n) ?? null);
        break;
      }
      case 'closed': {
        const tasks = closed(data.tasks);
        if (tasks.length) blocks.push({ kind: 'closed', key, tasks, reopened: [] });
        break;
      }
      case 'turn':
        for (const id of [...open.keys()]) end(id, 2);
        if (data.outcome === 'stopped') note(key, text(data.detail) || 'You stopped the agent.');
        else if (data.outcome !== 'ok') note(key, text(data.detail) || 'The agent failed.', true);
        break;
      case 'gate':
        note(key, data.passed ? 'The hand-in was accepted.' : `The hand-in was refused: ${text(data.text)}`, !data.passed);
        break;
      case 'run':
        for (const id of [...open.keys()]) end(id, 2);
        if (data.phase === 'start') note(key, `${stepWords(text(data.step))} with ${[nameOf(text(data.profile)), text(data.model)].filter(Boolean).join(', ')}`);
        else note(key, text(data.detail) || (data.outcome === 'ok' ? 'Done.' : data.outcome === 'stopped' ? 'Stopped.' : ''), data.outcome === 'failed');
        break;
    }
  }
  return blocks;
}
