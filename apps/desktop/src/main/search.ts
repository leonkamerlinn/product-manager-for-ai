// Looking for words in a folder, and for its files: ripgrep, which leaves out what git ignores.
import { spawn } from 'node:child_process';
import type { FoundLine, Found, SearchOptions } from '../shared/bridge.ts';

const LINES_MAX = 1000;
const FILES_MAX = 100_000;
/** A longer line shows this much around its first find. */
const TEXT_MAX = 400;
const COMMON = ['--no-config', '--hidden', '--glob=!.git'];

export interface Searcher {
  files(root: string): Promise<string[]>;
  search(root: string, words: string, options: SearchOptions, signal?: AbortSignal): Promise<Found>;
}

interface Match {
  type: string;
  data: { path: { text?: string }; lines: { text?: string }; line_number: number; submatches: { start: number; end: number }[] };
}

/** ripgrep counts bytes; a line on the screen has characters. */
function lineOf(match: Match['data']): FoundLine {
  const raw = Buffer.from(match.lines.text ?? '', 'utf8');
  let text = raw.toString('utf8').replace(/\r?\n$/, '');
  let at = match.submatches.map((m): [number, number] => {
    const start = raw.subarray(0, m.start).toString('utf8').length;
    return [start, start + raw.subarray(m.start, m.end).toString('utf8').length];
  });
  if (text.length > TEXT_MAX && at.length) {
    const from = Math.max(0, at[0][0] - 60);
    text = text.slice(from, from + TEXT_MAX);
    at = at.map(([a, b]): [number, number] => [a - from, Math.min(b - from, text.length)]).filter(([a, b]) => a < b);
  }
  return { n: match.line_number, text, at };
}

export function searcher(rg: string): Searcher {
  /** Gives each line to `take`, which says false when it has enough. */
  function run(root: string, args: string[], take: (line: string) => boolean, signal?: AbortSignal): Promise<void> {
    return new Promise((done, fail) => {
      const child = spawn(rg, [...COMMON, ...args], { cwd: root, signal, stdio: ['ignore', 'pipe', 'pipe'] });
      let rest = '';
      let wrong = '';
      let enough = false;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (text: string) => {
        if (enough) return;
        const lines = (rest + text).split('\n');
        rest = lines.pop()!;
        for (const line of lines) {
          if (!line || take(line)) continue;
          enough = true;
          child.kill();
          return;
        }
      });
      child.stderr.on('data', (text: string) => (wrong += text.slice(0, 4000)));
      child.on('error', fail);
      child.on('close', (code) => {
        // 1: nothing found. 2: something could not be read, and what was found is still good.
        if (enough || code === 0 || code === 1 || !wrong.includes('error')) return done();
        fail(new Error(/error: (.+)/.exec(wrong)?.[1] ?? wrong.trim()));
      });
    });
  }

  return {
    async files(root) {
      const all: string[] = [];
      await run(root, ['--files'], (line) => all.push(line) < FILES_MAX);
      return all;
    },
    async search(root, words, options, signal) {
      const files = new Map<string, FoundLine[]>();
      let count = 0;
      let cut = false;
      const args = ['--json', '--max-filesize=2M', '--sort=path'];
      args.push(options.case ? '--case-sensitive' : '--ignore-case');
      if (!options.regex) args.push('--fixed-strings');
      if (options.word) args.push('--word-regexp');
      if (options.include) args.push(`--glob=${options.include}`);
      await run(
        root,
        [...args, '--regexp', words, '.'],
        (line) => {
          const said = JSON.parse(line) as Match;
          if (said.type !== 'match') return true;
          if (count === LINES_MAX) {
            cut = true;
            return false;
          }
          const path = (said.data.path.text ?? '').replace(/^\.\//, '');
          if (!path) return true;
          count++;
          files.set(path, [...(files.get(path) ?? []), lineOf(said.data)]);
          return true;
        },
        signal,
      );
      return { files: [...files].map(([path, lines]) => ({ path, lines })), cut };
    },
  };
}
