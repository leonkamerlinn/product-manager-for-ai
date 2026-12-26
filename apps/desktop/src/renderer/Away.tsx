// A project that is not on this Mac: its folder is gone, it was taken out, or it was never here.
// What can be done about it is the same everywhere: clone it, say where its folder is, delete it.
import { useEffect, useState } from 'react';
import type { Away } from '../shared/bridge.ts';
import { DeleteProject } from './DeleteProject.tsx';
import { attempt, desk, lookAtRunner, runner, store, tell, useDesk } from './desk.ts';
import { seen, Trouble, useGitHub } from './github.tsx';
import { Dialog, Empty, Pencil } from './parts.tsx';
import { to } from './route.ts';

const LOOK_MS = 10_000;

/** Null when it is on this Mac; undefined until that is known. */
export function useAway(project: string | null): Away | null | undefined {
  const view = runner.use();
  const [found, setFound] = useState<{ project: string; away: Away | null } | null>(null);
  const here = project !== null && !!view?.projects.includes(project);
  const load = () => {
    if (project === null || here) return;
    desk.away(project).then((away) => setFound((was) => (was?.project === project && JSON.stringify(was.away) === JSON.stringify(away) ? was : { project, away })), () => {});
  };
  useEffect(load, [project, here]);
  useDesk((e) => e.type === 'state' && load());
  useEffect(() => {
    if (project === null || here) return;
    const timer = setInterval(load, LOOK_MS);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, here]);
  if (project === null || here) return null;
  return found?.project === project ? found.away : undefined;
}

export const notHere = (project: string) => `${project} isn't on this Mac`;
/** Why a message box or an agent cannot go on. */
export const folderGone = (project: string) => `The folder of ${project} is not on this Mac`;
const short = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/)/, '~');

/** Clones that the owner stopped: their end is no news. */
const stopped = new Set<string>();

/** The repositories that are being cloned from this window, and what each is called here. */
export const cloning = store<Record<string, string>>({});

/** Goes on when the page that began it is gone. */
export async function clone(o: { repository: string; project: string | null; folder: string | null; name: string | null }): Promise<string | null> {
  const called = o.project ?? o.name ?? o.repository.split('/')[1];
  stopped.delete(called);
  cloning.set((was) => ({ ...was, [o.repository]: called }));
  try {
    const project = await desk.cloneProject(o);
    tell(`${project} is on this Mac.`);
    return project;
  } catch (e) {
    if (!stopped.delete(called)) tell((e as Error).message, true);
    return null;
  } finally {
    cloning.set(({ [o.repository]: _, ...others }) => others);
    lookAtRunner();
  }
}
export function stopClone(project: string): void {
  stopped.add(project);
  void attempt(() => desk.cancelClone(project));
}

/** The one project that is being deleted: the dialog outlives the page it was opened on. */
export const deleting = store<{ project: string; github: string | null } | null>(null);

/** `few`: without the way to delete it. */
function Ways({ project, away, few }: { project: string; away: Away; few?: boolean }) {
  const view = runner.use();
  const busyNow = view?.cloning.includes(project) ?? false;
  // Only what was noted here is an address. A name that looks like one is anybody's.
  const { now, again } = useGitHub(away.github ? { find: away.github } : project.includes('/') ? {} : { find: project });
  const [other, setOther] = useState<{ folder: string | null; path: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function locate(folder: string | null, anyway?: boolean) {
    setOther(null);
    setBusy(true);
    const said = await attempt(() => desk.locateProject(project, folder, anyway));
    setBusy(false);
    if (!said) return;
    if ('other' in said) return setOther({ folder: said.other.folder, path: said.folder });
    tell(said.renamed ? `${project} is back. Its folder has another name. An agent that you start there by hand goes by that name, and would make a second project.` : `${project} is back.`);
    lookAtRunner();
  }

  if (away.why === 'removed')
    return (
      <div className="ways">
        <button type="button" className="btn ink" disabled={busy} onClick={() => void locate(away.path)}>
          Add it again
        </button>
      </div>
    );

  const repositories = now?.repositories ?? [];
  const one = repositories.length === 1 ? repositories[0] : null;
  if (busyNow)
    return (
      <div className="ways">
        <div>
          <span className="working">
            <Pencil /> Cloning…
          </span>
          <button type="button" className="btn" onClick={() => stopClone(project)}>
            Cancel
          </button>
        </div>
      </div>
    );
  return (
    <div className="ways">
      <div>
        {now?.account.ok && !one ? (
          <a className="btn ink" href={to.fromGitHub(project)}>
            Choose it on GitHub…
          </a>
        ) : (
          <button type="button" className="btn ink" disabled={!one || busy} onClick={() => one && void clone({ repository: one.name, project, folder: null, name: null }).then((done) => done ?? again())}>
            Clone from GitHub
          </button>
        )}
        {!now ? (
          <span className="muted">Looking on GitHub…</span>
        ) : one ? (
          <span className="muted">
            {one.name}, {seen(one)}
          </span>
        ) : (
          now.account.ok && (
            <span className="muted">
              {repositories.length ? `${repositories.length} repositories are called ${project}` : away.github ? `${away.github} is not there any more, or you may not see it` : `No repository of yours is called ${project}`}
            </span>
          )
        )}
      </div>
      {now && !now.account.ok && <Trouble account={now.account} again={again} />}
      <div>
        <button type="button" className="btn" disabled={busy} onClick={() => void locate(null)}>
          Choose its folder…
        </button>
        <span className="muted">{away.why === 'gone' ? 'if you only moved it' : 'if you have it already'}</span>
      </div>
      {!few && (
        <div>
          <button type="button" className="btn" disabled={busy} onClick={() => deleting.set({ project, github: one?.name ?? away.github })}>
            Delete from Plan desk…
          </button>
        </div>
      )}
      {other && (
        <Dialog label="Another repository" onClose={() => setOther(null)}>
          <h2>Use this folder for {project}?</h2>
          <p>
            {other.folder ? `This folder is ${other.folder}` : 'This folder has no repository on GitHub'}, and the project was {away.github}.
          </p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setOther(null)}>
              Go back
            </button>
            <button type="button" className="btn ink" onClick={() => void locate(other.path, true)}>
              Use it anyway
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const why = (away: Away) =>
  away.why === 'gone'
    ? `${short(away.path)} was moved or deleted.`
    : away.why === 'removed'
      ? `You took this project out of Plan desk on this Mac. Its folder is still at ${short(away.path)}.`
      : 'Plan desk knows it, and its code is not here.';

const titled = (project: string, away: Away) => (away.why === 'removed' ? `${project} is taken out` : notHere(project));

/** The whole page, for a project without tasks. */
export function AwayPage({ project, away }: { project: string; away: Away }) {
  return (
    <div className="scroll">
      <section className="col away" aria-label={titled(project, away)}>
        <div>
          <h2>{titled(project, away)}</h2>
          <p className="muted">{why(away)}</p>
        </div>
        <Ways project={project} away={away} />
      </section>
    </div>
  );
}

/** Above the project's tasks: they can be read and answered all the same. */
export function AwayStrip({ project, away }: { project: string; away: Away }) {
  return (
    <section className="away strip" aria-label={titled(project, away)}>
      <p>
        <b>{titled(project, away)}.</b> {why(away)}
      </p>
      <Ways project={project} away={away} />
    </section>
  );
}

/** Where its code would be. `quiet`: what can be done is beside it. */
export function AwaySmall({ project, away, quiet }: { project: string; away: Away; quiet: boolean }) {
  return (
    <Empty title={titled(project, away)}>
      <p>{why(away)}</p>
      {!quiet && <Ways project={project} away={away} few />}
    </Empty>
  );
}

/** One for the window. */
export function Deleting() {
  const now = deleting.use();
  return now && <DeleteProject key={now.project} {...now} onClose={() => deleting.set(null)} />;
}
