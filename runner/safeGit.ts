// Git's own settings can name programs: hooks, a file monitor, filters, merge drivers, a signing program. An agent
// can write the settings of the repository it works in, and the runner's git runs outside the
// agent's session. So the runner's own git in a chat's copy takes programs only from the user's
// settings (global and system), never from the repository's.
//
// Not covered: how a fetch connects (the address, `core.sshCommand`, a credential helper, a proxy).
// A repository sets those in the ordinary course, to pick a key or an account, and a task's fetch
// and the user's own git use them too.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Git LFS set up for one repository only (`git lfs install --local`) writes exactly these. */
const LFS: Record<string, string> = { clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process' };
/** What a filter that is not the user's does: nothing. */
const OFF: Record<string, string> = { clean: 'cat', smudge: 'cat', process: '', required: 'false' };

interface Setting {
  scope: string;
  name: string;
  value: string;
}

/** Settings of Git LFS that name a program. It reads the repository's settings itself, so they cannot be switched off from here. */
const LFS_PROGRAM = /^lfs\.(?:extension|customtransfer)\.|^lfs\.(?:.*\.)?standalonetransferagent$/i;

/** Every filter, hook, merge driver and Git LFS setting there is, with where it comes from. */
function named(cwd: string): Promise<Setting[]> {
  return new Promise((done, fail) => {
    execFile('git', ['config', '-z', '--show-scope', '--get-regexp', '^(filter|hook|lfs|merge\\..*)\\.'], { cwd, timeout: 30_000, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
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

/**
 * The repositories inside this one that git is asked to look into: that is stronger than
 * `diff.ignoreSubmodules`. By its settings, or by `.gitmodules`, as it is in the folder and as git knows it.
 */
async function lookedInto(cwd: string): Promise<string[]> {
  const env = { ...process.env, LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1' };
  const ask = (...from: string[]) =>
    new Promise<string[]>((done, fail) => {
      execFile('git', ['config', '-z', ...from, '--name-only', '--get-regexp', '^submodule\\..*\\.ignore$'], { cwd, timeout: 30_000, env }, (error, stdout) => {
        if (error && error.code !== 1) return fail(new Error(`git config failed in ${cwd}: ${error.message}`));
        done(stdout.split('\0').filter(Boolean));
      });
    });
  // It reads git's list of files: that must start nothing either, nor fetch what is not there.
  const say = (...args: string[]) => new Promise<string | null>((done) => execFile('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, timeout: 30_000, env }, (error, stdout) => done(error ? null : stdout.trimEnd())));
  const [top, known] = await Promise.all([say('rev-parse', '--show-toplevel'), say('rev-parse', '--verify', '--quiet', ':.gitmodules')]);
  const file = top && join(top, '.gitmodules');
  const lists = await Promise.all([ask(), file && existsSync(file) ? ask('--file', file) : [], known ? ask('--blob', known) : []]);
  return [...new Set(lists.flat())];
}

/**
 * What goes between `git` and its command, in a folder an agent works in. Not for `git add`: that
 * looks into the repositories inside this one all the same, so they have to be left out by name. `cwd` must be the folder
 * the command works on: settings may be in force in one copy of a repository only. Fails when the
 * repository names a program in a way that cannot be switched off.
 */
export async function safeGitArgs(cwd: string): Promise<string[]> {
  const args = ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.pager=cat', 'commit.gpgSign=false', 'push.gpgSign=false', 'merge.verifySignatures=false', 'log.showSignature=false', 'advice.addEmbeddedRepo=false'];
  // No tidying up in the background, and no going into a repository inside this one: it has settings of its own.
  args.push('gc.auto=0', 'maintenance.auto=false', 'submodule.recurse=false', 'diff.ignoreSubmodules=dirty', 'status.submoduleSummary=false', 'protocol.ext.allow=never');
  const [all, inner] = await Promise.all([named(cwd), lookedInto(cwd)]);
  for (const name of inner) {
    if (/[=\n]/.test(name)) throw new Error(`The repository's settings or its .gitmodules have a name that cannot be switched off from outside (${name}), and git would look into that repository with its own settings.`);
    args.push(`${name}=dirty`);
  }
  const theirs = (s: Setting) => s.scope === 'global' || s.scope === 'system';
  for (const s of all) {
    if (theirs(s)) continue;
    // `-c` ends a name at its first "=": such a one would stay in force.
    if (LFS_PROGRAM.test(s.name) || /[=\n]/.test(s.name)) throw new Error(`The repository's git settings name a program (${s.name}) that Plan desk will not run. Remove the setting, or set it for your account with git config --global.`);
    if (s.name.startsWith('lfs.')) continue;
    if (s.name.startsWith('hook.')) {
      args.push(`${s.name.slice(0, s.name.lastIndexOf('.'))}.enabled=false`);
      continue;
    }
    if (s.name.startsWith('merge.')) {
      // `false` fails: the lines count as a conflict, and a person decides.
      if (/\.driver$/i.test(s.name)) args.push(`${s.name}=${all.filter((o) => theirs(o) && o.name === s.name).pop()?.value ?? 'false'}`);
      continue;
    }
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
