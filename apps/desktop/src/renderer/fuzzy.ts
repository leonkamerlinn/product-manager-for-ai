// Files by a few of their letters, the likeliest first.
export interface Ranked {
  path: string;
  /** Which characters of the path were meant. */
  at: number[];
}

const run = (from: number, length: number) => Array.from({ length }, (_, i) => from + i);

/** Lower is better; null when the letters are not there in this order. */
function score(path: string, words: string): { score: number; at: number[] } | null {
  const text = path.toLowerCase();
  const name = text.lastIndexOf('/') + 1;
  const inName = text.indexOf(words, name);
  if (inName >= 0) return { score: (inName === name ? 0 : 1000) + text.length, at: run(inName, words.length) };
  const inPath = text.indexOf(words);
  if (inPath >= 0) return { score: 2000 + text.length, at: run(inPath, words.length) };
  // Scattered, in the name if they all fit there.
  for (const start of [name, 0]) {
    const at: number[] = [];
    let i = start;
    for (const c of words) {
      i = text.indexOf(c, i);
      if (i < 0) break;
      at.push(i++);
    }
    if (at.length === words.length) return { score: 3000 + (start === name ? 0 : 1000) + (at.at(-1)! - at[0]) * 10 + text.length, at };
  }
  return null;
}

export function rank(paths: string[], typed: string, most = 60): Ranked[] {
  const words = typed.toLowerCase().replace(/\s+/g, '');
  if (!words) return paths.slice(0, most).map((path) => ({ path, at: [] }));
  const found: (Ranked & { score: number })[] = [];
  for (const path of paths) {
    const s = score(path, words);
    if (s) found.push({ path, ...s });
  }
  return found.sort((a, b) => a.score - b.score || (a.path < b.path ? -1 : 1)).slice(0, most).map(({ path, at }) => ({ path, at }));
}
