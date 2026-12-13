// A new project on this Mac, for the menu bar app's New project… window: a folder with a git
// repository, a README.md and the owner's description (PROMPT.md) in a first commit, and names to
// call it suggested by Claude from that description.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { DriverConfig } from './config.ts';
import { ClaudeDriver } from './drivers.ts';
import { git } from './worktree.ts';

/** A folder name a project may have: it is the project's name in Plan desk too. */
export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MAX_NAMES = 5;

/** Why a folder cannot become a new project; null when it can. */
export function newProjectProblem(folder: string): string | null {
  const name = basename(folder);
  if (!PROJECT_NAME.test(name)) return `"${name}" cannot be a project's name: use letters, digits, dots, dashes or underscores (100 at most), starting with a letter or digit.`;
  if (!existsSync(dirname(folder))) return `The folder ${dirname(folder)} is not there.`;
  if (existsSync(folder)) {
    if (!statSync(folder).isDirectory()) return `${folder} is a file.`;
    if (readdirSync(folder).length) return `${folder} is not empty: New project makes a project in a new or empty folder. To serve a folder that has a project, add it as a repository.`;
  }
  return null;
}

/** The last line git said, on one line: its reason, without the command it ran. */
const reasonOf = (e: unknown) =>
  String((e as Error).message ?? e)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? 'git failed';

/**
 * Makes the folder (or takes the empty one there), a repository on `main`, and its first commit.
 * When git cannot (no name and email for it, a signing that fails), what it made is taken away
 * again: a folder with a repository and no commit could not be tried again, nor start a task.
 */
export async function makeProject(folder: string, description: string): Promise<void> {
  const name = basename(folder);
  const existed = existsSync(folder);
  try {
    mkdirSync(folder, { recursive: true });
    const text = description.trim() ? `${description.replace(/\s+$/, '')}\n` : '';
    writeFileSync(join(folder, 'README.md'), text ? `# ${name}\n\n${text}` : `# ${name}\n`);
    if (text) writeFileSync(join(folder, 'PROMPT.md'), text);
    await git(folder, ['init', '--quiet', '--initial-branch=main']);
    await git(folder, ['add', '--', 'README.md', ...(text ? ['PROMPT.md'] : [])]);
    await git(folder, ['commit', '--quiet', '--no-verify', '-m', `Start ${name}`]);
  } catch (e) {
    // The folder was new, or empty: all in it is what this made.
    if (existed) for (const entry of readdirSync(folder)) rmSync(join(folder, entry), { recursive: true, force: true });
    else rmSync(folder, { recursive: true, force: true });
    throw new Error(`git could not make the project's first commit (${reasonOf(e)}), so nothing was made. Check that git has your name and email (git config --global user.email), then try again.`);
  }
}

const LETTERS: Record<string, string> = { đ: 'dj', ß: 'ss', æ: 'ae', ø: 'o', ł: 'l' };

/** Letters with accents as plain ones (č → c, đ → dj), as the runner's branch names do. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[đßæøł]/g, (c) => LETTERS[c])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

/**
 * The names in Claude's answer that make a folder: lower case words joined by dashes, one to
 * four words, no repeats, five at most. A line or a comma's part is a name only when it is one:
 * an introduction ("Here are 5 names:"), a sentence ("I need more details.") and a gloss after a
 * dash or in brackets are not.
 */
export function folderNames(said: string): string[] {
  const names: string[] = [];
  for (const piece of said.split(/\n|,|;/)) {
    let words = piece
      // a list's mark, Markdown's emphasis and code marks
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
      .replace(/[*`"']/g, '')
      .trim();
    if (!words || /[:.!?]$/.test(words)) continue;
    words = words.split(/\s[-–—]\s|:\s|\s\(/)[0].trim();
    const name = plain(words)
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '');
    const count = name.split(/[-_]/).filter(Boolean).length;
    if (!name || count < 1 || count > 4 || name.length > 60 || !PROJECT_NAME.test(name) || names.includes(name)) continue;
    names.push(name);
    if (names.length === MAX_NAMES) break;
  }
  return names;
}

/** As much of the description as the names need: a long one would only cost usage (and past a megabyte not even run). */
const DESCRIPTION_MAX = 8000;

const promptFor = (description: string) =>
  `Suggest ${MAX_NAMES} short names for a new software project, to be its folder and repository name. ` +
  'Each in lower case, words joined by dashes, at most three words. Answer with the names only, one per line, nothing else.\n\n' +
  `The project:\n${description.trim().slice(0, DESCRIPTION_MAX)}`;

/** Asks the account's CLI (a small model, no tools, no tool servers, nothing kept) for names. */
export function suggestNames(driver: DriverConfig, description: string, opts: { timeoutMs?: number } = {}): Promise<string[]> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  // The account's folder as a run's (ClaudeDriver.env), and a folder of no project: none's CLAUDE.md, settings or hooks.
  const env = new ClaudeDriver('names', driver, { serverUrl: '' }).env();
  const args = [
    '-p',
    promptFor(description),
    '--model',
    'haiku',
    '--output-format',
    'json',
    '--no-session-persistence',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
  ];
  return new Promise((resolve, reject) => {
    const child = execFile(driver.command, args, { env, cwd: tmpdir(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const answer = stdout
        .split('\n')
        .map((line) => {
          try {
            return JSON.parse(line) as { type?: string; is_error?: boolean; result?: unknown };
          } catch {
            return null;
          }
        })
        .find((e) => e?.type === 'result');
      if (answer && !answer.is_error && typeof answer.result === 'string') {
        const names = folderNames(answer.result);
        if (names.length) return resolve(names);
      }
      // Never the error's own message: it holds the whole command line, the description included.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const why = error?.killed
        ? `Claude took longer than ${Math.round(timeoutMs / 1000)} s`
        : code === 'ENOENT'
          ? `${driver.command} is not installed or not on the PATH`
          : (answer && typeof answer.result === 'string' && answer.result) || stderr.trim().split('\n').pop() || 'it gave no names';
      reject(new Error(`Claude suggested no names: ${why.replace(/\s+/g, ' ').trim().slice(0, 300)}`));
    });
    // Nothing comes on standard input: the CLI would wait three seconds for it.
    child.stdin?.end();
  });
}
