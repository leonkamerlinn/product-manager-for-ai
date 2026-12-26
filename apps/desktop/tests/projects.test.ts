// Which projects are not on this Mac, where they were, and the clones that are under way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, type RunnerConfig } from '../../../runner/config.ts';
import { notePlace } from '../../../runner/places.ts';
import { awayOf, cloner, missingOf } from '../src/main/projects.ts';
import { runnerLink } from '../src/main/runner.ts';
import { isolateGit, makeRepo, sh, tmp } from '../../../tests/support/git.ts';

isolateGit();

const serving = (repos: Record<string, string>): RunnerConfig => ({ ...defaultConfig(), repos: Object.fromEntries(Object.entries(repos).map(([n, path]) => [n, { path }])) });
/** A folder with projects in it, each a repository. */
function code(...names: string[]): string {
  const folder = tmp('code');
  for (const n of names) {
    mkdirSync(join(folder, n));
    sh(join(folder, n), 'init', '-q');
  }
  return folder;
}

test('a project is gone, taken out, or not on this Mac', () => {
  const home = tmp('home');
  const folder = code('one', 'two', 'out', 'before');
  const at = (n: string) => join(folder, n);
  const config = serving({ one: at('one'), two: at('two'), gone: at('gone') });
  notePlace(home, 'gone', { path: at('gone'), github: 'someone/gone' });
  notePlace(home, 'out', { path: at('out'), github: 'someone/out' });
  notePlace(home, 'lost', { path: '/nowhere/lost', github: 'someone/lost' });
  assert.equal(awayOf(home, config, 'one'), null);
  assert.deepEqual(awayOf(home, config, 'gone'), { why: 'gone', path: at('gone'), github: 'someone/gone' });
  assert.deepEqual(awayOf(home, config, 'out'), { why: 'removed', path: at('out'), github: 'someone/out' });
  assert.deepEqual(awayOf(home, config, 'before'), { why: 'removed', path: at('before'), github: null }, 'taken out before places were noted');
  assert.deepEqual(awayOf(home, config, 'web'), { why: 'elsewhere', path: at('web'), github: null });
  assert.deepEqual(awayOf(home, config, 'lost'), { why: 'elsewhere', path: at('lost'), github: 'someone/lost' }, 'where it was is no place any more');
  assert.deepEqual(missingOf(config), ['gone']);

  renameSync(join(at('one'), '.git'), join(at('one'), 'git'));
  assert.deepEqual(awayOf(home, config, 'one'), { why: 'gone', path: at('one'), github: null }, 'without git it is no project');
});

test('a project’s name leads to no other folder', () => {
  const home = tmp('home');
  const folder = code('one');
  mkdirSync(join(folder, 'in'));
  const config = serving({ one: join(folder, 'one'), two: join(folder, 'two') });
  for (const [name, called] of [['../../up', '__.._up'], ['/etc', '_etc'], ['..', '_'], ['my app', 'my_app']]) assert.equal(awayOf(home, config, name)!.path, join(folder, called), name);
});

test('a folder that another project has is not offered for this one', () => {
  const home = tmp('home');
  const folder = code('shop-new');
  const config = serving({ shop: join(folder, 'shop-new') });
  assert.equal(awayOf(home, config, 'shop-new')!.why, 'elsewhere');
});

test('one clone of a project at a time; it can be stopped, and quitting stops them all', async () => {
  const seen: string[][] = [];
  const ends: ((v: { project: string } | Error) => void)[] = [];
  let changes = 0;
  const clones = cloner({
    onChange: () => void changes++,
    ask: (args, o) =>
      new Promise((done, fail) => {
        seen.push(args);
        ends.push((v) => (v instanceof Error ? fail(v) : done(v as never)));
        o?.signal?.addEventListener('abort', () => fail(new Error('The clone was stopped. Nothing of it is left.')));
      }),
  });
  const first = clones.start({ repository: 'someone/shop', target: '/code/shop', project: 'shop' });
  assert.deepEqual(clones.now(), ['shop']);
  assert.throws(() => clones.start({ repository: 'someone/shop', target: '/code/shop', project: 'shop' }), /being cloned already/);
  assert.deepEqual(seen, [['clone', 'someone/shop', '/code/shop', '--project', 'shop']]);
  ends[0]({ project: 'shop' });
  assert.equal(await first, 'shop');
  assert.deepEqual([clones.now(), changes], [[], 2]);

  const second = clones.start({ repository: 'someone/web', target: '/code/site', project: null });
  assert.deepEqual([clones.now(), seen[1]], [['site'], ['clone', 'someone/web', '/code/site']]);
  clones.stop('site');
  await assert.rejects(second, /was stopped/);
  const third = clones.start({ repository: 'someone/web', target: '/code/site', project: null });
  const ended = clones.stopAll();
  await assert.rejects(third, /was stopped/);
  await ended;
  assert.deepEqual(clones.now(), []);
  clones.stop('site');
});

test('a command that is stopped may tidy up before it ends', async (t) => {
  const dir = tmp('program');
  const script = join(dir, 'index.mjs');
  writeFileSync(script, "process.on('SIGTERM', () => setTimeout(() => { console.error('Nothing is left.'); process.exit(1); }, 200));\nconsole.log('up');\nsetInterval(() => {}, 1000);\n");
  const link = runnerLink({ home: tmp('home'), program: { node: process.execPath, script, path: process.env.PATH! }, onEvent: () => {}, onLink: () => {} });
  t.after(() => link.close());
  const stop = new AbortController();
  const going = link.command(['clone'], { signal: stop.signal });
  await new Promise((r) => setTimeout(r, 500));
  stop.abort();
  await assert.rejects(going, { message: 'Nothing is left.' });
  assert.ok(makeRepo());
});
