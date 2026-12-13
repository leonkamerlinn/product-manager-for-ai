// A new project on this Mac, for the menu bar app's New project… window: a folder with a git
// repository, a README.md and the owner's description (PROMPT.md) in a first commit, and names to
// call it suggested by Claude from that description.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expandHome, type DriverConfig } from './config.ts';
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

/** Makes the folder (or takes the empty one there), a repository on `main`, and its first commit. */
export async function makeProject(folder: string, description: string): Promise<void> {
  const name = basename(folder);
  mkdirSync(folder, { recursive: true });
  const text = description.trim() ? `${description.replace(/\s+$/, '')}\n` : '';
  writeFileSync(join(folder, 'README.md'), text ? `# ${name}\n\n${text}` : `# ${name}\n`);
  if (text) writeFileSync(join(folder, 'PROMPT.md'), text);
  await git(folder, ['init', '--quiet', '--initial-branch=main']);
  await git(folder, ['add', '--', 'README.md', ...(text ? ['PROMPT.md'] : [])]);
  await git(folder, ['commit', '--quiet', '--no-verify', '-m', `Start ${name}`]);
}

/** The names in Claude's answer that make a folder: lower case words joined by dashes, no repeats, five at most. */
export function folderNames(said: string): string[] {
  const names: string[] = [];
  for (const raw of said.split('\n')) {
    const words = raw
      // a list's mark, Markdown's emphasis and code marks
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
      .replace(/[*`_"']{2,}|[*`"']/g, '')
      .trim();
    if (!words) continue;
    const name = words
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, '');
    if (!name || name.length > 60 || name.includes('.') || !PROJECT_NAME.test(name) || names.includes(name)) continue;
    names.push(name);
    if (names.length === MAX_NAMES) break;
  }
  return names;
}

const promptFor = (description: string) =>
  `Suggest ${MAX_NAMES} short names for a new software project, to be its folder and repository name. ` +
  'Each in lower case, words joined by dashes, at most three words. Answer with the names only, one per line, nothing else.\n\n' +
  `The project:\n${description.trim()}`;

/** Asks the account's CLI (a small model, no tools, no tool servers, nothing kept) for names. */
export function suggestNames(driver: DriverConfig, description: string, opts: { timeoutMs?: number } = {}): Promise<string[]> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_CONFIG_DIR;
  if (driver.config_dir) env.CLAUDE_CONFIG_DIR = expandHome(driver.config_dir);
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
    const child = execFile(driver.command, args, { env, timeout: opts.timeoutMs ?? 90_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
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
      const why = (answer && typeof answer.result === 'string' && answer.result) || stderr.trim().split('\n').pop() || error?.message || 'no answer';
      reject(new Error(`Claude suggested no names: ${why.slice(0, 300)}`));
    });
    // Nothing comes on standard input: the CLI would wait three seconds for it.
    child.stdin?.end();
  });
}
