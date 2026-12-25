// Git's own settings can name programs: hooks, a file monitor, filters, a signing program. An agent
// can write the settings of the repository it works in, and the runner's git runs outside the
// agent's session. So the runner's own git in a chat's copy takes programs only from the user's
// settings (global and system), never from the repository's.
//
// Not covered: the address and the ssh command a fetch uses (`core.sshCommand` in a repository is an
// ordinary way to pick a key, and a task's fetch uses it too).
import { execFile } from 'node:child_process';

/** Git LFS set up for one repository only (`git lfs install --local`) writes exactly these. */
const LFS: Record<string, string> = { clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process' };
/** What a filter that is not the user's does: nothing. */
const OFF: Record<string, string> = { clean: 'cat', smudge: 'cat', process: '', required: 'false' };

interface Setting {
  scope: string;
  name: string;
  value: string;
}

/** Every filter setting there is, with where it comes from. */
function filters(cwd: string): Promise<Setting[]> {
  return new Promise((done, fail) => {
    execFile('git', ['config', '-z', '--show-scope', '--get-regexp', '^filter\\.'], { cwd, timeout: 30_000, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
      // Exit code 1 is "none". Any other failure ends the call: going on without the list would run them.
      if (error && error.code !== 1) return fail(new Error(`git config failed in ${cwd}: ${error.message}`));
      const parts = stdout.split('\0');
      const found: Setting[] = [];
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const cut = parts[i + 1].indexOf('\n');
        found.push({ scope: parts[i], name: cut < 0 ? parts[i + 1] : parts[i + 1].slice(0, cut), value: cut < 0 ? 'true' : parts[i + 1].slice(cut + 1) });
      }
      done(found);
    });
  });
}

/** What goes between `git` and its command, in a folder an agent works in. */
export async function safeGitArgs(cwd: string): Promise<string[]> {
  const args = ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.pager=cat', 'commit.gpgSign=false', 'advice.addEmbeddedRepo=false'];
  const all = await filters(cwd);
  const theirs = (s: Setting) => s.scope === 'global' || s.scope === 'system';
  for (const s of all) {
    if (theirs(s)) continue;
    const field = s.name.slice(s.name.lastIndexOf('.') + 1).toLowerCase();
    const driver = s.name.slice('filter.'.length, s.name.lastIndexOf('.'));
    if (driver === 'lfs' && (s.value === LFS[field] || field === 'required')) continue;
    const own = all.filter((o) => theirs(o) && o.name === s.name).pop()?.value ?? OFF[field];
    if (own !== undefined) args.push(`${s.name}=${own}`);
    // A program that is off must not make git refuse the file.
    if (own === OFF[field] && !all.some((o) => theirs(o) && o.name === `filter.${driver}.required`)) args.push(`filter.${driver}.required=false`);
  }
  return [...new Set(args)].flatMap((a) => ['-c', a]);
}
