// Task mentions ("#8") in text. One rule for the web's links and the server's related tasks, so they
// can't drift apart. Pure, so the web bundle can import it.
//
// Not mentions: GitHub pull requests ("PR #13", "PRs #24 and #25"), GitHub issues, section and step
// numbers, colours ("color #333"), look-alikes ("a#8", "&#8217;", "#/t/8"), and anything in code or links.

export const TASK_REF = /(?<![\w&/#])#([1-9]\d{0,5})(?!\w)/g;

/** A word that makes "#N" something else, maybe followed by a list ("PRs #24, #25 and #26"). */
const NOT_A_TASK_BEFORE = /\b(?:PRs?|pull requests?|GitHub issues?|sections?|steps?|colou?rs?)\s*:?\s*(?:#\d+\s*(?:,|and|or|&)\s*)*$/i;
/** Only the text just before a match is checked, so long texts stay linear. */
const LOOKBACK = 80;

/** True when the "#N" at `index` is a pull request, a section, a colour… rather than a task. */
export function notATask(text: string, index: number): boolean {
  return NOT_A_TASK_BEFORE.test(text.slice(Math.max(0, index - LOOKBACK), index));
}

/** A fence closes only with the same character, at least as long, and nothing after it (CommonMark). */
const FENCED_CODE = /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[`~]*[ \t]*$|(?![\s\S]))/gm;
/** A code span never crosses a blank line, so a stray backtick doesn't hide the rest of the text. */
const INLINE_CODE = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g;
/** "[#13](…/pull/13)": the web never links a mention inside a link, so it isn't one here either. */
const INLINE_LINK = /\[[^\]\n]*\]\([^)\n]*\)/g;

/** The task numbers mentioned in Markdown text, outside code and links. */
export function taskRefs(text: string): Set<number> {
  const prose = text.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ').replace(INLINE_LINK, ' ');
  const out = new Set<number>();
  for (const m of prose.matchAll(TASK_REF)) {
    if (!notATask(prose, m.index)) out.add(Number(m[1]));
  }
  return out;
}
