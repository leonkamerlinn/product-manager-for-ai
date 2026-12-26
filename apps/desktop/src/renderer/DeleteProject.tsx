// Before a project is deleted: what goes with it, what stays, and what is in the way.
import { useCallback, useEffect, useState } from 'react';
import { href } from '../../../../web/src/nav.ts';
import type { Deletion } from '../shared/bridge.ts';
import { desk, lookAtRunner, tell } from './desk.ts';
import { Dialog } from './parts.tsx';
import { to } from './route.ts';

const tasks = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

function words({ tasks: n, unfinished, chats, copies }: Deletion): string[] {
  const said: string[] = [];
  if (n) said.push(`${tasks(n)} with ${n === 1 ? 'its' : 'their'} plans, messages and pictures ${n === 1 ? 'is' : 'are'} deleted for good, here and in the web app.${unfinished ? ` ${n === 1 ? 'It is' : `${unfinished} of them ${unfinished === 1 ? 'is' : 'are'}`} not finished.` : ''}`);
  else said.push('It has no tasks. Its name goes from Plan desk, here and in the web app.');
  const rest = [chats ? `Its ${chats === 1 ? 'chat goes' : `${chats} chats go`} too.` : '', copies ? 'What agents left in their copies goes to the Trash.' : ''].filter(Boolean).join(' ');
  return rest ? [...said, rest] : said;
}

export function DeleteProject({ project, github, onClose }: { project: string; github: string | null; onClose: () => void }) {
  const [found, setFound] = useState<Deletion | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = useCallback(() => desk.deletion(project).then(setFound, (e: Error) => setWrong(e.message)), [project]);
  useEffect(() => void look(), [look]);

  async function go() {
    setBusy(true);
    setWrong(null);
    try {
      const said = await desk.deleteProject(project, found!.tasks);
      // They may be somewhere else by now.
      if (window.location.hash.startsWith(href.project(project))) window.location.hash = to.newChat();
      lookAtRunner();
      tell(said);
      onClose();
    } catch (e) {
      setWrong((e as Error).message);
      setBusy(false);
      // What the dialog says is what there is now.
      await look();
    }
  }
  const problem = found?.problem ?? null;
  return (
    <Dialog label={`Delete ${project}`} onClose={() => busy || onClose()}>
      <h2>Delete {project} from Plan desk?</h2>
      {!found && !wrong && <p className="muted">Looking at what is in it…</p>}
      {found && !problem && words(found).map((w) => <p key={w}>{w}</p>)}
      {found && !problem && github && <p>The repository on GitHub stays.</p>}
      {(wrong ?? problem) && (
        <p className="wrong" role="alert">
          {wrong ?? problem}
        </p>
      )}
      <div className="row end">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Go back
        </button>
        {problem ? (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setFound(null);
              setWrong(null);
              void look();
            }}
          >
            Look again
          </button>
        ) : (
          <button type="button" className="btn ink" disabled={!found || busy} onClick={() => void go()}>
            {busy ? 'Deleting…' : found?.tasks ? `Delete ${tasks(found.tasks)}` : 'Delete'}
          </button>
        )}
      </div>
    </Dialog>
  );
}
