// What an agent wants to do, for the owner to decide on: all of it. What the card has no place of
// its own for is under it by name, so nothing is allowed that was not on the screen.

export interface Wants {
  words: string;
  body: string;
  /** What the agent says it is for. */
  why: string;
  /** Everything else that was asked for with it. */
  rest: [name: string, value: string][];
}

/** Letters that cannot be seen, that turn the text around them, or that look like a plain space: they are written out. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u2800]|(?!\n|\t)\p{Cc}|(?! )\p{Zs}/gu;
const seen = (text: string) =>
  text.replace(HIDDEN, (c) => {
    const code = c.codePointAt(0)!.toString(16);
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}`;
  });
const shown = (v: unknown) => seen(typeof v === 'string' && v.trim() ? v : JSON.stringify(v) ?? '');
const lines = (sign: string, text: string) =>
  text
    ? text
        .replace(/\n$/, '')
        .split('\n')
        .map((l) => `${sign} ${l}`)
        .join('\n')
    : '';

export function wants({ tool, input }: { tool: string; input: Record<string, unknown> }): Wants {
  const left = new Map(Object.entries(input));
  /** A text of the input. What is taken is shown in its place; what is something else stays in the rest. */
  const take = (name: string): string => {
    const v = left.get(name);
    if (typeof v !== 'string' || !v) return '';
    left.delete(name);
    return v;
  };
  const made = (words: string, body: string, why = take('description')): Wants => ({ words, body: seen(body), why: seen(why), rest: [...left].map(([name, v]) => [seen(name), shown(v)]) });
  const change = (from: { take: (name: string) => string }) => [lines('-', from.take('old_string')), lines('+', from.take('new_string'))];

  switch (tool) {
    case 'Bash':
      return made('The agent asks: may it run this?', take('command'));
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit': {
      const file = take('file_path') || take('notebook_path');
      const parts = [[...change({ take }), lines('+', take('content')), lines('+', take('new_source'))].filter(Boolean).join('\n')];
      const edits = left.get('edits');
      if (Array.isArray(edits) && edits.every((e) => e && typeof e === 'object')) {
        left.delete('edits');
        for (const edit of edits as Record<string, unknown>[]) {
          const own = new Map(Object.entries(edit));
          const text = (name: string) => {
            const v = own.get(name);
            if (typeof v !== 'string') return '';
            own.delete(name);
            return v;
          };
          parts.push([...change({ take: text }), ...[...own].map(([name, v]) => `${name}: ${shown(v)}`)].filter(Boolean).join('\n'));
        }
      }
      return made('The agent asks: may it change this file?', [file, ...parts].filter(Boolean).join('\n\n'));
    }
    case 'Read':
      return made('The agent asks: may it read this file?', take('file_path'));
    case 'WebFetch':
      return made('The agent asks: may it open this page?', take('url'), take('prompt'));
    case 'ExitPlanMode':
      return made('The agent has a plan. May it start?', take('plan'), '');
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const why = take('description');
  const body = left.size ? JSON.stringify(Object.fromEntries(left), null, 2) : '';
  left.clear();
  return made(`The agent asks: may it use ${mcp ? `${mcp[2]} of ${mcp[1]}` : tool}?`, body, why);
}
