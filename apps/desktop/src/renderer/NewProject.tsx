// A new project: its folder, git with a first commit, and what it is about. Then the first chat.
import { useEffect, useState } from 'react';
import { Head } from './ChatPane.tsx';
import type { RunnerView } from '../shared/bridge.ts';
import { attempt, desk, lookAtRunner, remember, remembered, runner, tell } from './desk.ts';
import { to } from './route.ts';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Why a new project cannot be called so; null when it can, or nothing is typed yet. */
export function nameProblem(name: string, view: RunnerView | null): string | null {
  if (!name) return null;
  if (view?.projects.includes(name) || view?.missing.includes(name) || view?.cloning.includes(name)) return 'A project has this name already.';
  return NAME.test(name) ? null : 'Letters, digits, dots, dashes and underscores, and a letter or digit first.';
}

/** The two ways a project begins. */
export const Kinds = ({ from }: { from: 'here' | 'github' }) => (
  <div className="switch">
    <div role="tablist" aria-label="Where it comes from">
      <a role="tab" href={to.newProject} aria-selected={from === 'here'}>
        Start one
      </a>
      <a role="tab" href={to.fromGitHub()} aria-selected={from === 'github'}>
        From GitHub
      </a>
    </div>
  </div>
);

export function NewProject() {
  const view = runner.use();
  const [description, setDescription] = useState(() => remembered('draft.project') ?? '');
  const [name, setName] = useState('');
  const [names, setNames] = useState<string[]>([]);
  const [folder, setFolder] = useState(() => remembered('projects-folder') ?? '');
  const [busy, setBusy] = useState<'names' | 'making' | null>(null);
  useEffect(() => {
    if (!folder) void desk.projectsFolder().then(setFolder, () => {});
  }, [folder]);
  useEffect(() => remember('draft.project', description || null), [description]);
  const problem = nameProblem(name, view);

  async function suggest() {
    setBusy('names');
    const found = await attempt(() => desk.suggestNames(description));
    setBusy(null);
    if (!found) return;
    setNames(found);
    if (!name) setName(found[0]);
  }
  async function make() {
    setBusy('making');
    const said = await attempt(() => desk.newProject({ folder, name, description }));
    setBusy(null);
    if (said === undefined) return;
    remember('draft.project', null);
    // The first message of its first chat, to send or to change.
    if (description.trim() && !remembered('draft.new')) remember('draft.new', 'Read PROMPT.md and suggest how to begin.');
    lookAtRunner();
    tell(said);
    if (window.location.hash === to.newProject) window.location.hash = to.newChat(name);
  }

  return (
    <>
      <Head title="New project">A folder with git and a first commit, which the runner then works on</Head>
      <Kinds from="here" />
      <div className="scroll">
        <form
          className="col doc"
          onSubmit={(e) => {
            e.preventDefault();
            void make();
          }}
        >
          <label className="tall">
            What is the project?
            <small>As you would tell an agent. It becomes PROMPT.md and the README.</small>
            <textarea rows={8} value={description} autoFocus onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label className="tall">
            Name
            <input type="text" className="mono" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
            {problem && <small className="wrong">{problem}</small>}
          </label>
          <div className="row wrap">
            <button type="button" className="btn" disabled={!description.trim() || busy !== null} onClick={() => void suggest()}>
              {busy === 'names' ? 'Asking Claude…' : 'Suggest names'}
            </button>
            {names.map((n) => (
              <button key={n} type="button" className={n === name ? 'btn sel' : 'btn'} aria-pressed={n === name} onClick={() => setName(n)}>
                {n}
              </button>
            ))}
          </div>
          <div className="row">
            <span className="muted">In</span>
            <span className="mono cut">{folder}</span>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void attempt(async () => {
                  const chosen = await desk.chooseFolder();
                  if (!chosen) return;
                  setFolder(chosen);
                  remember('projects-folder', chosen);
                })
              }
            >
              Change…
            </button>
          </div>
          <div className="row">
            <button className="btn ink" disabled={!name || !!problem || !folder || busy !== null}>
              {busy === 'making' ? 'Creating…' : 'Create project'}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
