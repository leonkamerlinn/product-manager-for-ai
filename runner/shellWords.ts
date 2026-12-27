// A command line as the shell would take it apart: into the commands in it, each as its words
// without their quotes. Not a shell: it knows quotes, what ends a command, `$(…)` and here
// documents, `eval` and a shell that is given its commands, which is enough to tell a command that
// is run from a text that only names it.

/** What stands before a command without being it. */
const BEFORE = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '(', 'time', 'command', 'exec', 'nohup', 'sudo', 'env', 'xargs', 'nice', 'timeout']);
const SHELLS = /(?:^|\/)(?:ba|z|da|k)?sh$/;

export function commandsIn(line: string): string[][] {
  const commands: string[][] = [];
  /** By command: the text it is given to read in the line itself. */
  const given = new Map<number, string>();
  /** The commands that read what the one before them prints. */
  const piped = new Set<number>();
  let words: string[] = [];
  let word: string | null = null;
  const inner: string[] = [];
  /** After `<<<`: the next word is not one of the command's, but what it reads. */
  let isText = false;
  const endWord = () => {
    if (word === null) return;
    if (isText) given.set(commands.length, word);
    else words.push(word);
    isText = false;
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  /** From just after `$(`: the place of its closing bracket. */
  const closing = (from: number): number => {
    let depth = 1;
    let quote = '';
    for (let i = from; i < line.length; i++) {
      const c = line[i];
      if (c === '\\' && quote !== "'") i++;
      else if (quote) quote = c === quote ? '' : quote;
      else if (c === "'" || c === '"') quote = c;
      else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return i;
    }
    return line.length;
  };
  /** The here documents begun on this line: the word that ends each, and whether the shell fills it in first. */
  let texts: { end: string; filled: boolean; of: number }[] = [];

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      word = (word ?? '') + line.slice(i + 1, end === -1 ? line.length : end);
      i = end === -1 ? line.length : end;
    } else if (c === '"') {
      word ??= '';
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === '\\') word += line[++i] ?? '';
        else if (line[i] === '$' && line[i + 1] === '(') {
          const end = closing(i + 2);
          inner.push(line.slice(i + 2, end));
          i = end;
        } else if (line[i] === '`') {
          const end = line.indexOf('`', i + 1);
          inner.push(line.slice(i + 1, end === -1 ? line.length : end));
          i = end === -1 ? line.length : end;
        } else word += line[i];
      }
    } else if (c === '\\') {
      const next = line[++i];
      if (next !== undefined && next !== '\n') word = (word ?? '') + next;
    } else if ((c === '$' && line[i + 1] === '(') || ((c === '<' || c === '>') && line[i + 1] === '(')) {
      const end = closing(i + 2);
      inner.push(line.slice(i + 2, end));
      word ??= '';
      i = end;
    } else if (c === '`') {
      const end = line.indexOf('`', i + 1);
      inner.push(line.slice(i + 1, end === -1 ? line.length : end));
      word ??= '';
      i = end === -1 ? line.length : end;
    } else if (line.startsWith('<<<', i)) {
      endWord();
      isText = true;
      i += 2;
    } else if (c === '<' && line[i + 1] === '<') {
      const here = /^<<-?\s*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/.exec(line.slice(i));
      if (here) {
        texts.push({ end: here[1] ?? here[2] ?? here[3], filled: here[3] !== undefined && !here[0].includes('\\'), of: commands.length });
        i += here[0].length - 1;
      }
      endWord();
    } else if (c === '\n') {
      endCommand();
      for (const { end, filled, of } of texts) {
        // Its lines are text, not commands: but for a shell, and for what is filled in.
        let text = '';
        for (;;) {
          const stop = line.indexOf('\n', i + 1);
          const next = line.slice(i + 1, stop === -1 ? line.length : stop);
          i = stop === -1 ? line.length : stop;
          if (next.trim() === end) break;
          text += `${next}\n`;
          if (stop === -1) break;
        }
        given.set(of, text);
        if (filled) inner.push(`: "${text.replace(/"/g, '')}"`);
      }
      texts = [];
    } else if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      endCommand();
      if (c === '|' && line[i + 1] !== '|' && line[i - 1] !== '|') piped.add(commands.length);
    }
    else if (/\s/.test(c)) endWord();
    else if (c === '#' && word === null) {
      const stop = line.indexOf('\n', i);
      i = (stop === -1 ? line.length : stop) - 1;
    } else word = (word ?? '') + c;
  }
  endCommand();

  const all = commands.map(bare);
  // What another shell is given to run, too.
  for (const [at, w] of all.entries()) {
    if (w[0] === 'eval') inner.push(w.slice(1).join(' '));
    if (!w[0] || !SHELLS.test(w[0])) continue;
    for (const [n, flag] of w.entries()) if (n > 0 && /^-\w*c$/.test(flag) && w[n + 1]) inner.push(w[n + 1]);
    // It reads its commands: from the line, or from what the commands before it print.
    for (let from = at; from >= 0; from--) {
      if (given.has(from)) inner.push(given.get(from)!);
      if (from < at) inner.push(all[from].slice(1).join(' '));
      if (!piped.has(from)) break;
    }
  }
  return [...all.filter((w) => w.length > 0), ...inner.flatMap(commandsIn)];
}

/** Without the settings and words before the command itself. */
function bare(words: string[]): string[] {
  let at = 0;
  let passed = false;
  while (at < words.length && (/^[A-Za-z_]\w*=/.test(words[at]) || BEFORE.has(words[at]) || (passed && /^(?:-.*|\d+[smh]?|\{\}|%)$/.test(words[at])))) {
    passed ||= BEFORE.has(words[at]);
    at++;
  }
  return words.slice(at);
}
