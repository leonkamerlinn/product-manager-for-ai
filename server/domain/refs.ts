// Task mentions ("#8") in text. One rule for the web's links and the server's related tasks, so they
// can't drift apart. GitHub pull requests ("PR #13") and look-alikes ("a#8", "&#8217;", "#/t/8") are not
// mentions. Pure, so the web bundle can import it.

export const TASK_REF = /(?<![\w&/#])#([1-9]\d{0,5})(?!\w)/g;
export const PULL_REQUEST_BEFORE = /\b(?:PRs?|pull requests?)\s*$/i;

const FENCED_CODE = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm;
const INLINE_CODE = /(`+)[\s\S]*?\1/g;
/** "[#13](…/pull/13)": the web never links a mention inside a link, so it isn't one here either. */
const INLINE_LINK = /\[[^\]\n]*\]\([^)\n]*\)/g;

/** The task numbers mentioned in Markdown text, outside code. */
export function taskRefs(text: string): Set<number> {
  const prose = text.replace(FENCED_CODE, ' ').replace(INLINE_CODE, ' ').replace(INLINE_LINK, ' ');
  const out = new Set<number>();
  for (const m of prose.matchAll(TASK_REF)) {
    if (PULL_REQUEST_BEFORE.test(prose.slice(0, m.index))) continue;
    out.add(Number(m[1]));
  }
  return out;
}
