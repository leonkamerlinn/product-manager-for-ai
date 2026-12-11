// Temporary git repositories for the runner's tests. Git reads no configuration but its own
// defaults here, so a test behaves the same on every machine.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Call once at the top of a test file: every git this process starts (the runner's too) ignores the user's own settings. */
export function isolateGit(): void {
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    GIT_TERMINAL_PROMPT: '0',
  });
}

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export const tmp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `plandesk-${name}-`)));

export function commit(repo: string, file: string, text: string, message = `add ${file}`): string {
  writeFileSync(join(repo, file), text);
  sh(repo, 'add', file);
  sh(repo, 'commit', '-q', '-m', message);
  return sh(repo, 'rev-parse', 'HEAD');
}

/** A repository with one commit on `branch` and no remote. */
export function makeRepo(branch = 'main'): string {
  const repo = tmp('repo');
  sh(repo, 'init', '-q', '-b', branch);
  commit(repo, 'README.md', '# test\n', 'first');
  return repo;
}

/** A bare remote with one commit on `branch`, and a clone of it. */
export function makeRepoWithRemote(branch = 'main'): { repo: string; remote: string } {
  const seed = makeRepo(branch);
  const remote = tmp('remote') + '/origin.git';
  sh(seed, 'clone', '-q', '--bare', seed, remote);
  const repo = tmp('clone') + '/work';
  sh(seed, 'clone', '-q', remote, repo);
  return { repo, remote };
}

/** Somebody else pushes a commit to the remote's branch. Returns its id. */
export function pushFromElsewhere(remote: string, branch: string, file: string): string {
  const other = tmp('other') + '/work';
  sh(tmp('cwd'), 'clone', '-q', remote, other);
  sh(other, 'checkout', '-q', branch);
  const sha = commit(other, file, `${file}\n`);
  sh(other, 'push', '-q', 'origin', branch);
  return sha;
}
