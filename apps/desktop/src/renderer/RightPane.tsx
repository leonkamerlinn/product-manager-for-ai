// The right side: what changed, the files, terminals, and the project's app.
import { useEffect, useRef, useState } from 'react';
import type { Place, Where } from '../shared/bridge.ts';
import { AwaySmall, useAway } from './Away.tsx';
import { BranchBar } from './BranchBar.tsx';
import { ChangesPane, useChanges } from './Changes.tsx';
import { code, onPlace } from './code.ts';
import { attempt, desk, isOwn, keyOf, runner, soon, tell } from './desk.ts';
import { FilesPane } from './FilesPane.tsx';
import { Dialog, Empty, Guarded, Icon } from './parts.tsx';
import { PreviewPane } from './PreviewPane.tsx';
import { TerminalPane } from './TerminalPane.tsx';
import { branching, lookAt, root, searching, tab, turnTo, wide, type Tab } from './view.ts';

interface Folder extends Where {
  place: Place;
  path: string;
}

/** Where the code of the page is. Undefined while it is looked up; null when it is not on this Mac. */
function useFolder(asked: Place | null, away: boolean): Folder | null | undefined {
  const key = keyOf(asked);
  const [found, setFound] = useState<{ key: string; folder: Folder | null } | null>(null);
  const again = useRef(() => {});
  useEffect(() => {
    if (!asked) return;
    let gone = false;
    const load = soon(() => desk.folder(asked).then((folder) => !gone && setFound((was) => (was?.key === key && JSON.stringify(was.folder) === JSON.stringify(folder) ? was : { key, folder })), () => !gone && setFound({ key, folder: null })), 20);
    load();
    again.current = load;
    const off = onPlace(asked, load);
    return () => {
      gone = true;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, away]);
  // A chat or a task without a copy shows the owner's own folder, and what happens there is told of that one.
  const shown = found?.key === key ? (found.folder?.place ?? null) : null;
  const there = keyOf(shown);
  useEffect(() => {
    if (!shown || there === key) return;
    return onPlace(shown, () => again.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [there, key]);
  return found?.key === key ? found.folder : undefined;
}

const TABS: [Tab, string][] = [
  ['changes', 'Changes'],
  ['files', 'Files'],
  ['terminal', 'Terminal'],
  ['preview', 'Preview'],
];

/** What was typed in a worktree that is gone, and was not saved: there is no file any more to save it to. */
function Left({ place, onClose }: { place: Place; onClose: () => void }) {
  const [files] = useState(() => code.unsavedIn(place));
  const text = () => files.map((path) => `${files.length > 1 ? `${path}\n\n` : ''}${code.box(place, path)?.text() ?? ''}`).join('\n\n');
  const end = () => {
    code.drop(place);
    onClose();
  };
  const copy = () =>
    attempt(async () => {
      await navigator.clipboard.writeText(text());
      end();
      tell('Copied.');
    });
  const later = () => {
    onClose();
    tell(`What you typed is kept until you quit, in case the worktree ${place.tree} comes back.`);
  };
  return (
    <Dialog label="What you typed is not saved" onClose={later}>
      <h2>What you typed is not saved</h2>
      <p>
        The worktree {place.tree} is not there any more. You typed in {files.slice(0, 5).join(', ')}
        {files.length > 5 && ` and ${files.length - 5} more`} there and did not save.
      </p>
      <div className="row end">
        <button type="button" className="btn" onClick={end}>
          Throw it away
        </button>
        <button type="button" className="btn ink" autoFocus onClick={() => void copy()}>
          Copy the text
        </button>
      </div>
    </Dialog>
  );
}

/** `beside`: the page of the project is beside it. */
export function RightPane({ asked, beside, onFolder }: { asked: Place | null; beside: boolean; onFolder: (place: Place | null) => void }) {
  const away = useAway(asked?.project ?? null);
  // An agent's copy without the project it is of has no history, and no changes to show.
  const there = useFolder(asked, !!away);
  const folder = away ? null : there;
  const now = tab.use();
  const full = wide.use();
  const place = folder?.place ?? null;
  const key = keyOf(place);
  useEffect(() => {
    onFolder(place);
    void attempt(async () => {
      await desk.watch(place);
      // Nobody watched it while something else was shown.
      if (place) await code.refresh(place);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => root.set(folder?.path ?? null), [folder?.path]);
  // The worktree that was looked at is gone, and this is the owner's own folder instead.
  const [left, setLeft] = useState<Place | null>(null);
  const lost = asked?.tree !== undefined && place && isOwn(place) ? asked : null;
  useEffect(() => {
    if (!lost) return;
    lookAt(lost.project, null);
    if (code.unsavedIn(lost).length) setLeft(lost);
    else tell(`The worktree ${lost.tree} is not there any more. This is your own folder.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyOf(lost)]);
  // Without code there is no list to open, now or later.
  useEffect(() => void ((away || !asked) && branching.set(false)), [away, asked]);
  return (
    <section id="right" aria-label="Code">
      {left && <Left place={left} onClose={() => setLeft(null)} />}
      {place && folder ? (
        <Code key={key} asked={asked!} folder={folder} />
      ) : (
        <>
          <Tabs now={now} full={full} count={0} />
          {asked && away ? (
            <AwaySmall project={asked.project} away={away} quiet={beside} />
          ) : (
            !asked && (
              <Empty title="No project is open">
                <p>Choose a chat, a task or a project on the left.</p>
              </Empty>
            )
          )}
        </>
      )}
    </section>
  );
}

function Tabs({ now, full, count }: { now: Tab; full: boolean; count: number }) {
  return (
    <div className="tabs">
      <div role="tablist" className="row" aria-label="Code">
        {TABS.map(([name, label]) => (
          <button key={name} type="button" role="tab" aria-selected={now === name} onClick={() => turnTo(name)}>
            {label}
            {name === 'changes' && count > 0 && ` ${count}`}
          </button>
        ))}
      </div>
      <span className="grow drag" />
      <button
        type="button"
        className="icon"
        aria-label="Search the project"
        title="Search the project"
        onClick={() => {
          searching.set(true);
          turnTo('files');
        }}
      >
        <Icon name="find" />
      </button>
      <button type="button" className="icon" aria-label={full ? 'Show the conversation' : 'Fill the window with the code'} title={full ? 'Show the conversation' : 'Fill the window with the code'} onClick={() => wide.set(!full)}>
        <Icon name="wide" />
      </button>
    </div>
  );
}

function Code({ asked, folder }: { asked: Place; folder: Folder }) {
  const now = tab.use();
  const full = wide.use();
  const view = runner.use();
  const { place } = folder;
  const changes = useChanges(place);
  const chat = view?.chats.find((c) => c.id === asked.chat) ?? null;
  /** The copy asked for is not there: this is the owner's own folder, and what is changed there is theirs. */
  const waits = (asked.chat !== undefined && place.chat === undefined) || (asked.task !== undefined && place.task === undefined);
  return (
    <>
      <Tabs now={now} full={full} count={waits ? 0 : (changes.view?.files.length ?? 0)} />
      <div id="body">
        {now === 'changes' && (
          <Guarded name="Changes">
            {waits ? (
              <Empty title="No changes yet">
                <p>{asked.chat !== undefined ? 'What the agent changes shows up here, line by line, as it works.' : 'This task has no copy of the code on this Mac. The agent gets one when it builds the plan you accepted. Files shows your own folder.'}</p>
              </Empty>
            ) : (
              <ChangesPane place={place} chat={place.chat !== undefined ? chat : null} changes={changes} />
            )}
          </Guarded>
        )}
        {now === 'files' && (
          <Guarded name="Files">
            <FilesPane place={place} path={folder.path} changes={changes} visible />
          </Guarded>
        )}
        <div className="hold" hidden={now !== 'terminal'}>
          <Guarded name="Terminal">
            <TerminalPane place={place} visible={now === 'terminal'} />
          </Guarded>
        </div>
        <div className="hold" hidden={now !== 'preview'}>
          <Guarded name="Preview">
            <PreviewPane place={place} chat={place.chat ?? null} visible={now === 'preview'} />
          </Guarded>
        </div>
      </div>
      <BranchBar asked={asked} place={place} where={folder} />
    </>
  );
}
