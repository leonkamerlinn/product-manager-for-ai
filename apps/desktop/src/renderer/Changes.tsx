// What an agent changed, file by file: kept, or put back. And the way a chat's work gets into main.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Chat, Delivery, GitView, Pair, Place, PullRequest } from '../shared/bridge.ts';
import { onPlace } from './code.ts';
import { attempt, desk, keyOf, remember, remembered, soon, tell, useSettled } from './desk.ts';
import { DiffView } from './DiffView.tsx';
import { Dialog, Empty, Icon } from './parts.tsx';
import { PublishButton } from './Publish.tsx';
import { look, wanted } from './view.ts';

type Changed = GitView['files'][number];
export interface Changes {
  /** Undefined while it is not read yet; null without git. */
  view: GitView | null | undefined;
  error: string | null;
}

/** What changed in a place, followed. */
export function useChanges(place: Place): Changes {
  const key = keyOf(place);
  const [changes, setChanges] = useState<Changes & { key: string }>({ key, view: undefined, error: null });
  useEffect(() => {
    let gone = false;
    let [looking, again] = [false, false];
    const read = () =>
      desk.changes(place).then(
        (view) => {
          // By name: a file that is kept stays where it was in the list.
          view?.files.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }));
          if (!gone) setChanges({ key, view, error: null });
        },
        (e: Error) => !gone && setChanges({ key, view: null, error: e.message }),
      );
    // One at a time: in a large project a look can take longer than the agent does to its next file.
    const load = soon(async () => {
      again = true;
      if (looking) return;
      looking = true;
      while (again && !gone) {
        again = false;
        await read();
      }
      looking = false;
    }, 60);
    load();
    const off = onPlace(place, load);
    return () => {
      gone = true;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return changes.key === key ? changes : { view: undefined, error: null };
}

function FileRow({ file, on, mine, busy, onShow, onKeep, onDiscard }: { file: Changed; on: boolean; mine: boolean; busy: boolean; onShow: () => void; onKeep: () => void; onDiscard: () => void }) {
  const cut = file.path.lastIndexOf('/') + 1;
  return (
    <li className={file.uncommitted ? 'file' : 'file kept'} data-on={on}>
      <button type="button" onClick={onShow} aria-current={on} title={file.path}>
        <span className="dot" />
        <span className="mono path">
          <span className="muted">{file.path.slice(0, cut)}</span>
          {file.path.slice(cut)}
        </span>
        {file.added ? <span className="plus mono">+{file.added}</span> : null}
        {file.removed ? <span className="minus mono">−{file.removed}</span> : null}
        {file.status === 'D' && <span className="minus">deleted</span>}
        {(file.status === 'A' || file.status === 'U') && <span className="muted">new</span>}
      </button>
      {!mine ? null : file.uncommitted ? (
        <>
          <button type="button" className="link" disabled={busy} onClick={onKeep}>
            Keep
          </button>
          <button type="button" className="link" disabled={busy} onClick={onDiscard}>
            Discard
          </button>
        </>
      ) : (
        <span className="link still">Kept</span>
      )}
    </li>
  );
}

function usePair(place: Place, file: Changed | undefined, at: string | undefined): Pair | string | null {
  const name = file ? `${keyOf(place)}:${file.path}` : '';
  const [read, setRead] = useState<{ name: string; pair: Pair | string } | null>(null);
  useEffect(() => {
    if (!file) return;
    let gone = false;
    desk.pair(place, file.path).then(
      (pair) => !gone && setRead({ name, pair }),
      (e: Error) => !gone && setRead({ name, pair: e.message }),
    );
    return () => void (gone = true);
    // `at`: when the changes were last looked at, so a file that goes on changing is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, at]);
  return read?.name === name ? read.pair : null;
}

export function ChangesPane({ place, chat, changes }: { place: Place; chat: Chat | null; changes: Changes }) {
  const { view, error } = changes;
  const ask = wanted.use();
  const [path, setPath] = useState<string | null>(null);
  const [sideBySide, setSideBySide] = useState(remembered('diff') === 'side');
  const [working, setWorking] = useState(false);
  const files = view?.files ?? [];
  const file = files.find((f) => f.path === path) ?? files[0];
  const pair = usePair(place, file, view?.at);
  // The next file moves up to where the last one was.
  const settled = useSettled(files.filter((f) => f.uncommitted).map((f) => f.path).join('\n'));

  // A file asked for in the conversation. One without changes opens in Files.
  const askKey = ask?.at === 'changes' ? ask.key : null;
  useEffect(() => {
    if (!ask || ask.at !== 'changes' || view === undefined) return;
    wanted.set(null);
    if (files.some((f) => f.path === ask.path)) setPath(ask.path);
    else look(ask.path, 'files', ask.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey, view === undefined]);

  const act = useCallback(
    async (what: () => Promise<unknown>) => {
      setWorking(true);
      await attempt(what);
      setWorking(false);
    },
    [setWorking],
  );

  /** The owner's own folder, no agent's copy. */
  const own = place.chat === undefined && place.task === undefined;
  if (view === undefined) return <div className="empty" />;
  if (view === null)
    return (
      <Empty title={error ? 'The changes could not be read' : 'No history here'}>
        <p>{error ?? 'This folder has no git commit yet, so there is nothing to compare with.'}</p>
      </Empty>
    );
  if (!files.length)
    return (
      <>
        <Empty title="No changes yet">
          <p>
            {place.chat !== undefined
              ? view.ahead > 0
                ? 'What you kept is in the main branch, and nothing new came since.'
                : 'What the agent changes shows up here, line by line, as it works.'
              : place.task !== undefined
                ? 'The agent has changed nothing yet. What it changes shows up here, line by line, as it works.'
                : 'Your own folder is as it was at the last commit.'}
          </p>
          {own && <PublishButton project={place.project} />}
        </Empty>
        {chat && view.ahead > 0 && <Leave place={place} chat={chat} view={view} />}
      </>
    );

  const busy = working || (chat !== null && !['idle', 'stopped', 'failed', 'limit'].includes(chat.state));
  const open = files.filter((f) => f.uncommitted).length;
  return (
    <>
      <ul className="files" aria-label="Changed files">
        {files.map((f) => (
          <FileRow
            key={f.path}
            file={f}
            on={f === file}
            mine={chat !== null}
            busy={busy || !settled}
            onShow={() => setPath(f.path)}
            onKeep={() => void act(() => desk.keepChanges(chat!.id, [f.path]))}
            onDiscard={() => void act(() => desk.discardChanges(chat!.id, [f.path]))}
          />
        ))}
      </ul>
      <div className="row sub">
        <span className="grow mono cut">{file.path}</span>
        <button type="button" className="link" onClick={() => look(file.path, 'files')} disabled={file.status === 'D'}>
          Edit
        </button>
        <button
          type="button"
          className="icon"
          aria-pressed={sideBySide}
          aria-label={sideBySide ? 'Show in one column' : 'Show before and after side by side'}
          title={sideBySide ? 'One column' : 'Side by side'}
          onClick={() => {
            setSideBySide(!sideBySide);
            remember('diff', sideBySide ? null : 'side');
          }}
        >
          <Icon name="split" />
        </button>
      </div>
      {pair === null ? (
        <div className="diff" />
      ) : typeof pair === 'string' ? (
        <Empty title="This file could not be read">
          <p>{pair}</p>
        </Empty>
      ) : pair.before === null && pair.after === null ? (
        <Empty title="No text to compare">
          <p>This is a picture or another file without text.</p>
        </Empty>
      ) : (
        <DiffView path={file.path} pair={pair} sideBySide={sideBySide} drawn={file.uncommitted ? 'draft' : 'kept'} />
      )}
      {chat ? (
        open > 0 ? (
          <div className="bar">
            <span className="grow muted">{busy && !working ? 'You can keep or discard once the agent is done' : 'Dashed blue is a draft until you keep it'}</span>
            <button type="button" className="btn" disabled={busy || !settled} onClick={() => void act(() => desk.discardChanges(chat.id, null))}>
              Discard all
            </button>
            <button type="button" className="btn ink" disabled={busy || !settled} onClick={() => void act(() => desk.keepChanges(chat.id, null))}>
              Keep all
            </button>
          </div>
        ) : (
          <Leave place={place} chat={chat} view={view} />
        )
      ) : (
        <div className="bar">
          <span className="grow muted">
            {place.task !== undefined
              ? `${view.uncommitted ? `${view.uncommitted} not committed yet, ` : ''}${view.ahead} ${view.ahead === 1 ? 'commit' : 'commits'} on the task's branch, ${view.branch}`
              : `Your own folder on branch ${view.branch}. Commit it in the terminal.`}
          </span>
          {own && <PublishButton project={place.project} />}
        </div>
      )}
    </>
  );
}

/** Everything is kept: into main it goes, by the owner's hand. */
function Leave({ place, chat, view }: { place: Place; chat: Chat; view: GitView }) {
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [pull, setPull] = useState<PullRequest | null | undefined>(undefined);
  const [writing, setWriting] = useState(false);
  const [merging, setMerging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [merged, setMerged] = useState(false);
  const head = view.commits[0]?.sha;
  const key = keyOf(place);
  useEffect(() => {
    let gone = false;
    setMerged(false);
    void attempt(async () => {
      const how = await desk.delivery(place);
      if (gone) return;
      setDelivery(how);
      const found = how === 'pr' ? await desk.pullRequest(place).catch(() => null) : null;
      if (!gone) setPull(found);
    });
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, head]);
  const main = view.base.replace(/^origin\//, '');
  const same = !!pull && !!head && pull.head.startsWith(head);

  async function push(title: string, body: string) {
    setBusy(true);
    const opened = await attempt(() => desk.openPullRequest(place, { title, body }));
    setBusy(false);
    if (!opened) return;
    setPull(opened);
    setWriting(false);
    tell(`Pull request ${opened.number} is open.`);
  }
  async function merge() {
    setBusy(true);
    const done = await attempt(async () => (await desk.mergeIntoMain(place, chat.title), true));
    setBusy(false);
    setMerging(false);
    if (!done) return;
    setMerged(true);
    tell(`Merged into ${main}.`);
  }

  return (
    <div className="bar">
      <span className="grow cut" title={view.branch}>
        {delivery === 'none' ? 'Kept. Its remote is not on GitHub, so push it in the terminal: ' : 'Kept on branch '}
        <span className="mono">{view.branch}</span>
      </span>
      {delivery === 'merge' &&
        (merged || view.ahead === 0 ? (
          <span className="muted">Merged into {main}</span>
        ) : (
          <button type="button" className="btn ink" disabled={busy} onClick={() => setMerging(true)}>
            Merge into {main}…
          </button>
        ))}
      {delivery === 'pr' && pull !== undefined && (
        <>
          {pull && (
            <button type="button" className="btn" onClick={() => void desk.openLink(pull.url)}>
              {pull.state === 'MERGED' ? 'Merged' : pull.state === 'CLOSED' ? 'Closed' : 'See'} pull request {pull.number}
            </button>
          )}
          {(!pull || pull.state === 'CLOSED' || (pull.state === 'MERGED' && !same)) && (
            <button type="button" className="btn ink" disabled={busy} onClick={() => setWriting(true)}>
              Open pull request…
            </button>
          )}
          {pull?.state === 'OPEN' && !same && (
            <button type="button" className="btn ink" disabled={busy} onClick={() => void push(chat.title, '')}>
              Send what you kept to pull request {pull.number}
            </button>
          )}
        </>
      )}
      {writing && <PullRequestDialog chat={chat} view={view} busy={busy} onClose={() => setWriting(false)} onOpen={push} />}
      {merging && (
        <Dialog label={`Merge into ${main}`} onClose={() => setMerging(false)}>
          <h2>
            Merge into {main} of {chat.project}?
          </h2>
          <p>
            {view.ahead} {view.ahead === 1 ? 'commit' : 'commits'} of this chat go into {main} in your own folder. If {main} changed the same lines, nothing is merged and you are told which files.
          </p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setMerging(false)}>
              Go back
            </button>
            <button type="button" className="btn ink" disabled={busy} onClick={() => void merge()}>
              Merge
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function PullRequestDialog({ chat, view, busy, onClose, onOpen }: { chat: Chat; view: GitView; busy: boolean; onClose: () => void; onOpen: (title: string, body: string) => Promise<void> }) {
  const start = useMemo(() => [...view.commits].reverse().map((c) => `- ${c.subject}`).join('\n'), [view.commits]);
  const [title, setTitle] = useState(chat.title);
  const [body, setBody] = useState(start);
  return (
    <Dialog label="Open pull request" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onOpen(title.trim(), body);
        }}
      >
        <h2>Open pull request</h2>
        <p>
          Branch <span className="mono">{view.branch}</span> is pushed to GitHub, to be merged into {view.base.replace(/^origin\//, '')} by you.
        </p>
        <label>
          Title
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
        <label>
          Description
          <textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <div className="row end">
          <button type="button" className="btn" onClick={onClose}>
            Go back
          </button>
          <button className="btn ink" disabled={busy || !title.trim()}>
            {busy ? 'Pushing…' : 'Push and open'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
