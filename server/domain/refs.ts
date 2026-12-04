// Task mentions ("#8") in text. One rule for the web's links and the server's related tasks, so they
// can't drift apart. Pure, so the web bundle can import it. Every step is linear in the text's length.
//
// Not mentions: GitHub pull requests ("PR #13", "PRs #24, #25, and #26"), GitHub issues, "step #2",
// "section #4", colours ("color: #333"), look-alikes ("a#8", "&#8217;", "#/t/8"), code and links.

export const TASK_REF = /(?<![\w&/#])#([1-9]\d{0,5})(?!\w)/g;

/** Between numbers in a list: "#24, #25, and #26", "#24-#26", "#24 / #25", "#24 to #26". */
const SEP = String.raw`(?:,\s*(?:and|or)\b|,|\band\b|\bor\b|&|[-–/]|\bto\b)`;
/**
 * A word that makes "#N" something else, maybe followed by a list. Step and section only right before
 * the number ("Step #2"), and not after "the", "this"…: "Next step: #19", "the steps #19 describes"
 * and "the section #19 added" are still mentions.
 */
const NOT_A_TASK_BEFORE = new RegExp(
  String.raw`(?:\b(?:PRs?|pull requests?|GitHub issues?)\s*:?\s*|\bcolou?r\s*:?\s*|(?<!\b(?:the|a|an|this|that|each|every)\s+)\b(?:step|section)\s+)(?:#\d+\s*${SEP}\s*)*$`,
  'i',
);
/** Only a list separator between two numbers: the second continues the first one's list. */
const LIST_GAP = new RegExp(String.raw`^\s*${SEP}\s*$`, 'i');
/** Only the text just before a match, on the same line, is checked: linear, and like the web's text nodes. */
const LOOKBACK = 80;

/** True when the "#N" at `index` is a pull request, a step, a colour… rather than a task. */
function notATask(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - LOOKBACK), index);
  return NOT_A_TASK_BEFORE.test(before.slice(before.lastIndexOf('\n') + 1));
}

/**
 * The task mentions in plain text, in order. A list is judged by its first item, however long:
 * "PRs #101, #102, … #116" has no task, "this section #10, #11, …" is all tasks. A list never goes on
 * to the next line, so bullets after "PR #12" are judged on their own.
 */
export function taskMentions(text: string): { index: number; length: number; n: number }[] {
  const out: { index: number; length: number; n: number }[] = [];
  let prev: { end: number; task: boolean } | null = null;
  for (const m of text.matchAll(TASK_REF)) {
    const gap: string = prev ? text.slice(prev.end, m.index) : '\n';
    const task: boolean = !gap.includes('\n') && LIST_GAP.test(gap) ? prev!.task : !notATask(text, m.index);
    prev = { end: m.index + m[0].length, task };
    if (task) out.push({ index: m.index, length: m[0].length, n: Number(m[1]) });
  }
  return out;
}

/** Stands in for removed code and links, so the words around them don't join up. */
const GAP = '￼';

/**
 * Fenced code, also inside list items (indented). It closes only with the same character, at least as
 * long, and nothing after it (CommonMark); an unclosed fence runs to the end.
 */
const FENCED_CODE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1(?:(?<=`)`*|(?<=~)~*)[ \t]*$|(?![\s\S]))/gm;
/** "[#13](…/pull/13)": the web never links a mention inside a link. No nested brackets, so it stays linear. */
const INLINE_LINK = /\[[^[\]\n]*\]\([^()\n]*\)/g;

/**
 * Code spans, the CommonMark way: a run of backticks pairs with the next run of the same length in its
 * paragraph; a run with no partner is plain text. One pass per paragraph.
 */
function stripCodeSpans(text: string): string {
  return text
    .split(/(\n[ \t]*\n)/)
    .map((para) => {
      const runs = [...para.matchAll(/`+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
      if (runs.length < 2) return para;
      const next = new Array<number>(runs.length).fill(-1);
      const seen = new Map<number, number>();
      for (let i = runs.length - 1; i >= 0; i--) {
        const len = runs[i].end - runs[i].start;
        next[i] = seen.get(len) ?? -1;
        seen.set(len, i);
      }
      let out = '';
      let from = 0;
      for (let i = 0; i < runs.length; i++) {
        if (runs[i].start < from || next[i] === -1) continue;
        out += para.slice(from, runs[i].start) + GAP;
        from = runs[next[i]].end;
      }
      return out + para.slice(from);
    })
    .join('');
}

/** The task numbers mentioned in Markdown text, outside code and links. */
export function taskRefs(text: string): Set<number> {
  const prose = stripCodeSpans(text.replace(FENCED_CODE, GAP)).replace(INLINE_LINK, GAP);
  return new Set(taskMentions(prose).map((m) => m.n));
}
