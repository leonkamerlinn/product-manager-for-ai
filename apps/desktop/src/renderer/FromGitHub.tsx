// The repositories the owner can reach on GitHub, to be cloned: as a new project, or as the code of
// one that Plan desk has already.
import { useContext, useEffect, useState } from 'react';
import { href } from '../../../../web/src/nav.ts';
import { ProjectsContext } from '../../../../web/src/projects.ts';
import type { Repository } from '../shared/bridge.ts';
import { clone, cloning, stopClone, useAway } from './Away.tsx';
import { Head } from './ChatPane.tsx';
import { attempt, desk, remember, remembered, runner } from './desk.ts';
import { seen, Trouble, useGitHub } from './github.tsx';
import { Kinds, nameProblem } from './NewProject.tsx';
import { Dialog, Empty, Pencil } from './parts.tsx';
import { to } from './route.ts';

const day = (iso: string) => {
  const at = new Date(iso);
  return at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(at.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
};

/** Drawn at most: more are found by typing. */
const SHOWN = 200;

export function FromGitHub({ project }: { project: string | null }) {
  const view = runner.use();
  const { now, again } = useGitHub({ repositories: true });
  const under = cloning.use();
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState<Repository | null>(null);
  const wanted = words.trim().toLowerCase();
  const all = (now?.repositories ?? []).filter((r) => r.name.toLowerCase().includes(wanted));

  async function start(o: { repository: string; folder: string | null; name: string | null }) {
    setChosen(null);
    const page = window.location.hash;
    const done = await clone({ ...o, project });
    if (done === null) return again();
    // They may be somewhere else by now.
    if (window.location.hash === page) window.location.hash = to.newChat(done);
  }

  return (
    <>
      <Head title={project ? `Clone ${project}` : 'New project'}>{project ? 'Choose the repository that has its code' : 'A repository you have on GitHub, cloned to this Mac'}</Head>
      {!project && <Kinds from="github" />}
      <div className="scroll">
        <div className="col doc">
          {now && !now.account.ok ? (
            <Trouble account={now.account} again={again} />
          ) : !now ? (
            <p className="muted">Looking on GitHub…</p>
          ) : (
            <>
              <input type="search" aria-label="Search" placeholder="Search your repositories" value={words} autoFocus spellCheck={false} onChange={(e) => setWords(e.target.value)} />
              <ul className="repos" aria-label="Repositories">
                {all.slice(0, SHOWN).map((r) => {
                  const here = now.here[r.name.toLowerCase()];
                  const called = under[r.name];
                  const about = (
                    <span className="grow">
                      <b>{r.name}</b>
                      <small className="muted">
                        {seen(r)}
                        {r.pushed_at ? `, ${day(r.pushed_at)}` : ', empty'}
                      </small>
                    </span>
                  );
                  return (
                    <li key={r.name}>
                      {called !== undefined ? (
                        <>
                          {about}
                          <span className="working">
                            <Pencil /> Cloning…
                          </span>
                          <button type="button" className="btn" onClick={() => stopClone(called)}>
                            Cancel
                          </button>
                        </>
                      ) : here ? (
                        <a href={href.project(here)}>
                          {about}
                          <small className="muted">{view?.missing.includes(here) ? 'Folder not found' : here === r.name.split('/')[1] ? 'on this Mac' : `on this Mac, as ${here}`}</small>
                        </a>
                      ) : (
                        <button type="button" onClick={() => setChosen(r)}>
                          {about}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {!all.length && (
                <Empty title={wanted ? 'No repository has that in its name' : 'No repositories yet'}>
                  <p>{wanted ? 'The list has those you own, those shared with you, and those of your organizations.' : 'You see those you own, those shared with you, and those of your organizations.'}</p>
                </Empty>
              )}
              {all.length > SHOWN && <p className="muted">{all.length - SHOWN} more. Type a part of the name.</p>}
            </>
          )}
        </div>
      </div>
      {chosen && <CloneDialog key={chosen.name} repository={chosen} project={project} onClose={() => setChosen(null)} onClone={start} />}
    </>
  );
}

function CloneDialog({ repository, project, onClose, onClone }: { repository: Repository; project: string | null; onClose: () => void; onClone: (o: { repository: string; folder: string | null; name: string | null }) => Promise<void> }) {
  const view = runner.use();
  const away = useAway(project);
  const known = useContext(ProjectsContext);
  const [name, setName] = useState(repository.name.split('/')[1]);
  const [folder, setFolder] = useState(() => (project ? '' : (remembered('projects-folder') ?? '')));
  useEffect(() => {
    if (!project && !folder) void desk.projectsFolder().then(setFolder, () => {});
  }, [project, folder]);
  const problem = project ? null : nameProblem(name, view);
  const joins = !project && !problem && known?.some((p) => p.name === name);
  return (
    <Dialog label={`Clone ${repository.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onClone({ repository: repository.name, folder: project ? null : folder, name: project ? null : name });
        }}
      >
        <h2>Clone {repository.name}?</h2>
        {project ? (
          <p>
            It becomes the code of {project}, in <span className="mono">{away?.path}</span>.
          </p>
        ) : (
          <>
            <label>
              Name
              <input type="text" className="mono" value={name} spellCheck={false} autoFocus onChange={(e) => setName(e.target.value)} />
            </label>
            {problem && <p className="wrong">{problem}</p>}
            {joins && <p>Plan desk has a project of this name already. This becomes its code on this Mac.</p>}
            <div className="row">
              <span className="muted">In</span>
              <span className="mono cut">{folder}</span>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void attempt(async () => {
                    const at = await desk.chooseFolder();
                    if (!at) return;
                    setFolder(at);
                    remember('projects-folder', at);
                  })
                }
              >
                Change…
              </button>
            </div>
          </>
        )}
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            Go back
          </button>
          <button className="btn ink" disabled={!!problem || (!project && !folder)}>
            {project ? 'Clone' : 'Clone and add'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
