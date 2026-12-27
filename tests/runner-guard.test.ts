// The guard on what a runner agent may push and run: only its task's branch goes to the task's
// repository, and no command merges a pull request. Pushes elsewhere, and the repository's own
// hooks, go on as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commandVerdict, ensureGuardHooks, guardEnv, pushVerdict, tidyRemote } from '../runner/guard.ts';
import { commit, isolateGit, makeRepoWithRemote, sh, tmp } from './support/git.ts';

isolateGit();

test('tidyRemote treats the ways of writing one GitHub repository alike', () => {
  for (const u of ['git@github.com:Acme/Shop.git', 'https://GitHub.com/acme/shop/', 'ssh://git@github.com/acme/shop.git'])
    assert.equal(tidyRemote(u), 'github.com/acme/shop', u);
  assert.equal(tidyRemote('/tmp/Remote.git'), '/tmp/Remote.git');
  assert.equal(tidyRemote('https://github.com//acme//shop.git'), 'github.com/acme/shop');
});

test('pushVerdict refuses a push to another network repository, and lets a local scratch repository through', () => {
  const ref = { localRef: 'refs/heads/x', localSha: 'a'.repeat(40), remoteRef: 'refs/heads/main', remoteSha: '0'.repeat(40) };
  const o = { branch: 'pm/7-fix', origin: 'git@github.com:acme/shop.git', refs: [ref] };
  assert.match(pushVerdict({ ...o, remoteUrl: 'https://github.com/acme/other.git' })!, /only to the task's own repository/);
  assert.ok(pushVerdict({ ...o, origin: null, remoteUrl: 'git@github.com:acme/shop.git' }));
  assert.ok(!pushVerdict({ ...o, remoteUrl: 'https://x-access-token:ghp_secret@github.com/acme/other' })!.includes('ghp_secret'));
  assert.equal(pushVerdict({ ...o, remoteUrl: '/tmp/scratch.git' }), null);
  assert.equal(pushVerdict({ ...o, remoteUrl: 'file:///tmp/scratch.git' }), null);
  // git's own rule: local only with exactly file:// or no colon before the first slash.
  for (const u of ['file:github.com:acme/other', 'FILE:///tmp/scratch.git', 'other-host:acme/other', 'ext::sh -c x'])
    assert.ok(pushVerdict({ ...o, remoteUrl: u }), u);
  assert.equal(pushVerdict({ ...o, remoteUrl: './scratch.git' }), null);
  assert.equal(pushVerdict({ ...o, remoteUrl: 'scratch/other.git' }), null);
});

test('pushVerdict: the task branch passes; main, a tag, a deletion and a second ref are refused; another repository passes', () => {
  const ref = (remoteRef: string, localSha = 'a'.repeat(40)) => ({ localRef: 'refs/heads/x', localSha, remoteRef, remoteSha: '0'.repeat(40) });
  const o = { branch: 'pm/7-fix', origin: 'git@github.com:acme/shop.git', remoteUrl: 'https://github.com/acme/shop' };
  assert.equal(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix')] }), null);
  assert.match(pushVerdict({ ...o, refs: [ref('refs/heads/main')] })!, /only its own branch, pm\/7-fix/);
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/tags/v1')] }));
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix', '0'.repeat(40))] }));
  assert.ok(pushVerdict({ ...o, refs: [ref('refs/heads/pm/7-fix'), ref('refs/heads/main')] }));
  assert.equal(pushVerdict({ ...o, remoteUrl: '/tmp/scratch.git', refs: [ref('refs/heads/main')] }), null);
  assert.equal(pushVerdict({ ...o, origin: null, remoteUrl: '/tmp/scratch.git', refs: [ref('refs/heads/main')] }), null);
});

test('commandVerdict refuses merges and pushes that skip the guard, and lets ordinary commands through', () => {
  for (const c of [
    'gh pr merge 12 --squash',
    'gh api -X PUT repos/acme/shop/pulls/12/merge',
    'curl -X PUT https://api.github.com/repos/a/b/pulls/3/merge',
    'git push --no-verify origin HEAD:main',
    'git -c core.hooksPath=/dev/null push',
    'GIT_CONFIG_COUNT=0 git push origin main',
    'cd x && gh pr merge 3',
    'gh pr --repo acme/shop merge 3',
    'gh api graphql -f query="mutation { mergePullRequest(input: {pullRequestId: \\"x\\"}) { clientMutationId } }"',
    'gh api -X PATCH repos/acme/shop/git/refs/heads/main -f sha=abc',
    'git push --no-verif origin HEAD:main',
    'export GIT_CONFIG_COUNT=0; git push origin main',
    'PLANDESK_TASK_BRANCH=main git push origin main',
    'unset PLANDESK_TASK_ORIGIN',
  ])
    assert.ok(commandVerdict(c), c);
  for (const c of ['gh pr create --fill', 'gh pr view 12 --json state,mergedAt', 'git push --force-with-lease origin pm/7-fix', 'npm test', 'grep -r merge src', 'echo GIT_CONFIG_COUNT', 'gh api repos/acme/shop/git/refs/heads/main', 'git log --merges'])
    assert.equal(commandVerdict(c), null, c);
});

/** A repository with a bare remote, a task worktree on pm/7-fix, the guard's hooks, and git run as the runner's agent runs it. */
function task() {
  const { repo, remote } = makeRepoWithRemote();
  const tree = join(tmp('trees'), 'task-7');
  sh(repo, 'worktree', 'add', '-q', '-b', 'pm/7-fix', tree, 'origin/main');
  const hooks = ensureGuardHooks(tmp('home'));
  const env = { ...process.env, ...guardEnv({ hooks, branch: 'pm/7-fix', origin: remote }) };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: tree, env, encoding: 'utf8' });
  writeFileSync(join(tree, 'fix.txt'), 'fixed\n');
  assert.equal(git('add', 'fix.txt').status, 0);
  assert.equal(git('commit', '-q', '-m', 'fix').status, 0);
  return { repo, remote, tree, git };
}

test("in a task worktree git pushes the task branch only", () => {
  const { repo, tree, git } = task();
  // Something on main that --all would push.
  commit(repo, 'main.txt', 'main\n');
  const ok = git('push', '-q', 'origin', 'pm/7-fix');
  assert.equal(ok.status, 0, ok.stderr);
  writeFileSync(join(tree, 'fix.txt'), 'fixed again\n');
  git('commit', '-q', '-am', 'again');
  const lease = git('push', '-q', '--force-with-lease', 'origin', 'pm/7-fix');
  assert.equal(lease.status, 0, lease.stderr);

  git('tag', 'v1');
  for (const args of [['HEAD:main'], ['v1'], [':pm/7-fix'], ['--all']]) {
    const refused = args[0] === '--all' ? git('push', '--all', 'origin') : git('push', 'origin', ...args);
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.match(refused.stderr, /submit_for_review/, args.join(' '));
  }

  // Another repository (a scratch remote a project's tests make) is not the task's: anything goes there.
  const scratch = tmp('scratch') + '/other.git';
  sh(tmp('cwd'), 'init', '-q', '--bare', scratch);
  const elsewhere = git('push', '-q', scratch, 'HEAD:main');
  assert.equal(elsewhere.status, 0, elsewhere.stderr);
});

test("the repository's own hooks still run, and its pre-push gets the refs git gave", () => {
  const { repo, tree, git } = task();
  const marks = tmp('marks');
  // husky's way: core.hooksPath in the repository's config, relative to the worktree's top.
  sh(repo, 'config', 'core.hooksPath', '.husky/_');
  mkdirSync(join(tree, '.husky', '_'), { recursive: true });
  const hook = (name: string, body: string) => {
    const file = join(tree, '.husky', '_', name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
  };
  hook('pre-commit', `echo ran > '${marks}/pre-commit'`);
  hook('pre-push', `cat > '${marks}/pre-push'`);

  writeFileSync(join(tree, 'more.txt'), 'more\n');
  git('add', 'more.txt');
  const made = git('commit', '-q', '-m', 'more');
  assert.equal(made.status, 0, made.stderr);
  assert.equal(readFileSync(join(marks, 'pre-commit'), 'utf8'), 'ran\n');

  const pushed = git('push', '-q', 'origin', 'pm/7-fix');
  assert.equal(pushed.status, 0, pushed.stderr);
  const head = sh(tree, 'rev-parse', 'HEAD');
  assert.equal(readFileSync(join(marks, 'pre-push'), 'utf8'), `refs/heads/pm/7-fix ${head} refs/heads/pm/7-fix ${'0'.repeat(40)}\n`);

  // A refused push never reaches the repository's own hook.
  rmSync(join(marks, 'pre-push'));
  const refused = git('push', 'origin', 'HEAD:main');
  assert.notEqual(refused.status, 0);
  assert.equal(existsSync(join(marks, 'pre-push')), false);
});

test('a pull request that only mentions "merge" passes; a merge with flags between is refused', () => {
  for (const c of [
    'gh pr create --title "feat: merge roles for executors" --body "x"',
    'gh pr create --title "Fix crosshair" --body "No merge conflicts with main."',
    'gh pr edit 12 --body "Do not merge yet"',
    'gh pr comment 12 --body "rebased, no merge conflicts now"',
    'gh pr list --search "merge conflict"',
  ])
    assert.equal(commandVerdict(c), null, c);
  for (const c of ['gh pr merge 12', 'gh pr --repo acme/shop merge 3', 'gh -R acme/shop pr merge 3 --squash', 'gh pr merge --auto --squash 4', 'gh pr "merge" 12', "gh 'pr' merge 12", 'gh pr me\\rge 12'])
    assert.ok(commandVerdict(c), c);
});

test("the runner's own documented variables may be set; the guard's may not", () => {
  assert.equal(commandVerdict('PLANDESK_HOME=$(mktemp -d) npm test'), null);
  assert.equal(commandVerdict('PLANDESK_CAFFEINATE=0 npm run runner -- run'), null);
  for (const c of ['PLANDESK_TASK_BRANCH=main git push origin main', 'export PLANDESK_TASK_ORIGIN=', 'unset PLANDESK_HOOKS']) assert.ok(commandVerdict(c), c);
});

test("an agent does not change gh's aliases (an alias could merge under another name)", () => {
  for (const c of ["gh alias set mm 'pr merge'", 'gh alias import aliases.yml', 'echo x && gh alias set --shell m "gh pr merge"']) assert.ok(commandVerdict(c), c);
  assert.equal(commandVerdict('gh alias list'), null);
});

test("a push that changes git's hooks setting is refused in any letter case, or by --config-env", () => {
  for (const c of ['git -c core.HooksPath=/dev/null push origin main', 'git -c CORE.HOOKSPATH=/x push', 'git --config-env=core.hooksPath=X push origin main', 'git push --NO-VERIFY origin main'])
    assert.ok(commandVerdict(c), c);
  assert.equal(commandVerdict('git -c user.name=me commit -m x && git push origin pm/7-fix'), null);
});

test("the runner's socket is the desktop app's: an agent does not answer its own questions through it", () => {
  for (const command of [
    `curl --unix-socket ~/.plandesk/runner.sock -X POST http://runner/chats/3/answer -d '{"allow":true}'`,
    'nc -U "$HOME/.plandesk/runner.sock"',
    'cd ~/.plandesk && curl --unix-socket runner.sock http://x/state',
    // The Mac's file system does not tell capitals apart, and the shell drops quotes.
    'curl --unix-socket ~/.plandesk/RUNNER.SOCK http://x/state',
    `curl --unix-socket ~/.plandesk/runner".so"ck http://x/state`,
    'curl --unix-socket ~/.plandesk/runner\\.sock http://x/state',
    'curl --unix-socket ~/.plandesk/runner.s* http://x/state',
    'curl --unix-socket ~/.plandesk/*.sock http://x/state',
    'curl --unix-socket "$PLANDESK_HOME"/runner.s* http://x/state',
    'curl --unix-socket=$HOME/.plandesk/runner.soc? http://x/state',
    'cd ~/.plandesk; nc -NU runner*',
    'socat - UNIX-CONNECT:/Users/me/.plandesk/runner.sock',
    `python3 -c "import socket; socket.socket(socket.AF_UNIX).connect('/Users/me/.plandesk/runner.sock')"`,
  ]) assert.match(commandVerdict(command) ?? '', /desktop app/, command);
  assert.equal(commandVerdict('curl --unix-socket /var/run/docker.sock http://localhost/version'), null);
});

test('a pattern that only looks like the socket is let through', () => {
  for (const command of [
    'node --test tests/runner-*.test.ts',
    'ls runner/*.ts',
    'cat ~/.plandesk/worktrees/shop/task-1/src/*.ts',
    'grep -rn "runner.*start" src',
    'node --test tests/runner*.test.ts',
    'ls runner*',
    'rg "runner[A-Z]"',
    'git commit -m "Who starts the runner?"',
    'gh pr create --title x --body "**Runner**: starts again"',
    'grep -rn "runner.sock" runner docs',
    'curl --unix-socket /var/run/docker.sock http://localhost/containers/runner*',
  ])
    assert.equal(commandVerdict(command), null, command);
});

// ---------- where the runner pushes ----------
const runnerPushes = { runnerPushes: true };

test('where the runner pushes, the agent pushes nothing to the task\'s repository', () => {
  const { repo, remote } = makeRepoWithRemote();
  const tree = join(tmp('trees'), 'task-7');
  sh(repo, 'worktree', 'add', '-q', '-b', 'pm/7-fix', tree, 'origin/main');
  const env = { ...process.env, ...guardEnv({ hooks: ensureGuardHooks(tmp('home')), branch: 'pm/7-fix', origin: remote, runnerPushes: true }) };
  const git = (...args: string[]) => spawnSync('git', args, { cwd: tree, env, encoding: 'utf8' });
  commit(tree, 'fix.txt', 'fixed\n');
  for (const args of [['pm/7-fix'], ['HEAD:main'], ['--force-with-lease', 'pm/7-fix']]) {
    const refused = git('push', ...args.filter((a) => a.startsWith('--')), 'origin', ...args.filter((a) => !a.startsWith('--')));
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.match(refused.stderr, /The runner pushes/, args.join(' '));
    assert.match(refused.stderr, /submit_for_review/);
  }
  const scratch = tmp('scratch') + '/other.git';
  sh(tmp('cwd'), 'init', '-q', '--bare', scratch);
  assert.equal(git('push', '-q', scratch, 'HEAD:main').status, 0, "a project's own tests may push to a scratch repository");
});

test('where the runner pushes, the agent writes nothing to GitHub', () => {
  for (const c of [
    'gh pr create --fill',
    'cd web && gh pr create --title "x" --body "y"',
    'GH_PROMPT_DISABLED=1 gh pr edit 12 --body x',
    'gh pr --repo acme/shop close 3',
    'gh -R acme/shop pr comment 3 --body hi',
    'gh pr review 3 --approve',
    'gh pr ready 3',
    'gh "pr" create --fill',
    'gh issue create --title x',
    'gh release create v1',
    'gh repo delete acme/shop --yes',
    'gh workflow run deploy.yml',
    'gh run rerun 12',
    'gh secret set TOKEN < token.txt',
    'gh api -X POST repos/acme/shop/issues -f title=x',
    'gh api repos/acme/shop/issues -f title=x',
    'gh api --method=DELETE repos/acme/shop/git/refs/heads/x',
    'gh api graphql -f query="mutation { closeIssue(input: {}) { clientMutationId } }"',
    'curl -X POST https://api.github.com/repos/a/b/issues -d "{}"',
    'curl -d "{}" https://api.github.com/repos/a/b/issues',
    `bash -lc 'gh pr create --fill'`,
    'if true; then gh pr create --fill; fi',
    'url=$(gh pr create --fill)',
    'echo 3 | xargs gh pr close',
    'gh pr merge 3',
  ])
    assert.ok(commandVerdict(c, runnerPushes), c);
  for (const c of [
    'gh pr view 12 --json state',
    'gh pr list --search "create close merge"',
    'gh pr diff 12',
    'gh pr checks 12',
    'gh pr checkout 12',
    'gh run view 12 --log-failed',
    'gh run list',
    'gh issue list',
    'gh issue view 3 --comments',
    'gh repo view',
    'gh repo clone a/b',
    'gh api repos/o/r/pulls/3/comments',
    'gh api -X GET search/issues -f q=x',
    `gh api graphql -f query='query { viewer { login } }'`,
    'gh auth status',
    'curl https://api.github.com/repos/a/b',
    'git commit -m "docs: when to use gh pr create"',
    `git commit -m "first line

gh pr create is the runner's now"`,
    'grep -rn "gh pr create" docs',
    `cat > notes.md <<'EOF'
gh pr create --fill
EOF`,
    'npm test',
  ])
    assert.equal(commandVerdict(c, runnerPushes), null, c);
  assert.match(commandVerdict('gh pr create --fill', runnerPushes)!, /The runner opens the pull request/);
  assert.equal(commandVerdict('gh pr create --fill'), null, 'elsewhere nothing changes');
  assert.ok(commandVerdict('PLANDESK_RUNNER_PUSHES= git push'), 'and the setting is not the agent\'s to change');
});

test('the hook of a run knows from its environment who pushes', () => {
  const settings = guardEnv({ hooks: '/h', branch: 'b', origin: null, runnerPushes: true });
  const guard = join(import.meta.dirname, '..', 'runner', 'guard.ts');
  const ask = (env: Record<string, string>) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', guard, 'command'], { env: { ...process.env, ...env }, input: JSON.stringify({ tool_input: { command: 'gh pr create --fill' } }), encoding: 'utf8' });
  assert.equal(ask(settings).status, 2);
  assert.equal(ask(guardEnv({ hooks: '/h', branch: 'b', origin: null })).status, 0);
});

test('a command inside another is looked at too', () => {
  for (const c of [
    'echo "url: `gh pr create --fill`"',
    'eval "gh pr create --fill"',
    "eval 'gh pr' create --fill",
    'bash <<EOF\ngh pr create --fill\nEOF',
    "sh -s <<'EOF'\ngh pr close 3\nEOF",
    'cat > notes.md <<EOF\n$(gh pr create --fill)\nEOF',
    'cat > notes.md <<EOF\nsee `gh pr close 3`\nEOF',
  ])
    assert.ok(commandVerdict(c, runnerPushes), c);
  for (const c of ["cat > notes.md <<'EOF'\nsee `gh pr close 3` and $(gh pr create)\nEOF", 'cat > notes.md <<EOF\ngh pr create --fill\nEOF', "echo 'use `gh pr create`'"]) assert.equal(commandVerdict(c, runnerPushes), null, c);
});

test('what gh is asked is read as gh reads it, and what is not known is refused', () => {
  for (const c of [
    'gh pr create --title x --body --help',
    'gh api -X GET -X POST repos/acme/shop/issues -f title=x',
    'gh api --method GET --method=DELETE repos/acme/shop/labels/x',
    'gh some-extension do it',
    'gh extension install someone/gh-thing',
    'gh agent-task create "do it"',
    'gh auth token',
  ])
    assert.ok(commandVerdict(c, runnerPushes), c);
  for (const c of ['gh --version', 'gh help pr', 'gh search prs --author someone', 'gh status', 'gh extension list', 'gh pr --help', 'gh pr']) assert.equal(commandVerdict(c, runnerPushes), null, c);
});

test("the guard's settings do not go missing", () => {
  for (const c of [
    'env -u PLANDESK_RUNNER_PUSHES git push origin pm/7-fix',
    'env --unset=PLANDESK_HOOKS git push',
    'env -uPLANDESK_TASK_ORIGIN git push',
    'env -i PATH="$PATH" git push origin pm/7-fix',
    'env --ignore-environment git push',
  ])
    assert.ok(commandVerdict(c), c);
  // Without the setting nobody knows who pushes: then the agent does not.
  const { PLANDESK_RUNNER_PUSHES: said, ...rest } = guardEnv({ hooks: '/h', branch: 'pm/7-fix', origin: 'git@github.com:acme/shop.git' });
  assert.equal(said, '0');
  const guard = join(import.meta.dirname, '..', 'runner', 'guard.ts');
  const push = (env: Record<string, string>) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', guard, 'pre-push', 'origin', 'git@github.com:acme/shop.git'], {
      env: { PATH: process.env.PATH, ...env },
      input: `refs/heads/x ${'a'.repeat(40)} refs/heads/pm/7-fix ${'0'.repeat(40)}\n`,
      encoding: 'utf8',
    });
  assert.equal(push({ ...rest, PLANDESK_RUNNER_PUSHES: '0' }).status, 0);
  assert.equal(push(rest).status, 1);
});

test('what a shell is given to read is looked at, and nothing after it is skipped', () => {
  for (const c of ['cat <<< "hi"\ngh pr create --fill', 'bash <<< "gh pr create --fill"', "cat <<'EOF' | bash\ngh pr create --fill\nEOF", "echo 'gh pr close 3' | sh", "cat <<'EOF' | tee log | bash -s\ngh pr close 3\nEOF"])
    assert.ok(commandVerdict(c, runnerPushes), c);
  for (const c of ["cat <<'EOF' | tee notes.md\ngh pr create --fill\nEOF", 'grep x <<< "gh pr create --fill"', "echo 'gh pr close 3' | cat; bash build.sh"]) assert.equal(commandVerdict(c, runnerPushes), null, c);
  for (const c of ['env -u GIT_CONFIG_COUNT git push origin main', 'env --unset=GIT_CONFIG_COUNT git push', 'env - PATH="$PATH" git push', 'env -iv git push', 'env -vu GIT_CONFIG_COUNT git push']) assert.ok(commandVerdict(c), c);
  assert.equal(commandVerdict('env FOO=1 git push origin pm/7-fix'), null);
});
