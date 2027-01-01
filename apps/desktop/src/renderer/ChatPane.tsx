// The middle: a conversation with an agent, and starting one.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ChatView, Setup } from '../shared/bridge.ts';
import { AskCard } from './AskCard.tsx';
import { folderGone, useAway } from './Away.tsx';
import { code } from './code.ts';
import { Composer, give, type Draft } from './Composer.tsx';
import { attempt, desk, remember, remembered, runner, soon, tell, useDesk } from './desk.ts';
import { Feed, useFollow, type FeedActions } from './Feed.tsx';
import { clock, Dialog, Empty, Icon } from './parts.tsx';
import { parse, to } from './route.ts';
import { drawer, look, wide } from './view.ts';

/** The line at the top of the middle column. */
export function Head({ title, children, right }: { title: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <header className="head">
      <button type="button" className="icon narrow" aria-label="Show tasks and chats" onClick={() => drawer.set(!drawer.get())}>
        <Icon name="menu" />
      </button>
      <div className="grow">
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {right}
      <button type="button" className="btn narrow" onClick={() => wide.set(true)}>
        Code
      </button>
    </header>
  );
}

/** Follows one chat: whole at first, then what comes in. */
function useChat(id: number): { view: ChatView | null; error: string | null } {
  const [view, setView] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useMemo(
    () =>
      soon(() => {
        desk.chat(id).then(
          (fresh) => {
            setError(null);
            setView(fresh);
          },
          (e: Error) => setError(e.message),
        );
      }, 30),
    [id],
  );
  useEffect(() => {
    setView(null);
    load();
  }, [load]);
  useDesk((e) => {
    // The runner is back after it was gone: words were missed.
    if (e.type === 'link' && e.link === 'up') load();
    if (!('id' in e) || e.id !== id) return;
    if (e.type === 'chat') load();
    if (e.type === 'entry')
      setView((was) => {
        if (!was || (was.feed.at(-1)?.seq ?? 0) >= e.entry.seq) return was;
        return { ...was, feed: [...was.feed, e.entry], writing: e.entry.kind === 'text' || e.entry.kind === 'thinking' ? null : was.writing };
      });
    if (e.type === 'delta')
      setView((was) => was && { ...was, writing: was.writing?.kind === e.kind ? { kind: e.kind, text: was.writing.text + e.text } : { kind: e.kind, text: e.text } });
  });
  return { view: view?.chat.id === id ? view : null, error };
}

export function ChatPane({ id }: { id: number }) {
  const { view, error } = useChat(id);
  const all = runner.use();
  const [setup, setSetup] = useState<Required<Setup> | null>(null);
  const [closing, setClosing] = useState(false);
  const [told, setTold] = useState(false);
  const follow = useFollow();
  const away = useAway(view?.chat.project ?? null);

  const image = useCallback((name: string) => desk.chatImage(id, name), [id]);
  const checkpoints = view?.chat.checkpoints;
  const project = view?.chat.project ?? '';
  const still = !!view && ['idle', 'stopped', 'failed', 'limit'].includes(view.chat.state);
  const actions = useMemo(
    (): FeedActions => ({
      onFile: (path) => look(path, 'changes'),
      onUndo: (n) => void attempt(() => desk.undoChat(id, n)),
      undoable: still ? new Set(checkpoints?.map((c) => c.n)) : new Set(),
      picture: image,
      chat: { id, project },
    }),
    [id, project, checkpoints, still, image],
  );

  if (!view)
    return error ? (
      <>
        <Head title="Chat" />
        <Empty title="This chat did not open">
          <p>{error}</p>
        </Empty>
      </>
    ) : (
      <Head title={all?.chats.find((c) => c.id === id)?.title ?? 'Chat'} />
    );

  const { chat, question } = view;
  const busy = !still;
  const place = { project: chat.project, chat: id };
  const typed = closing ? code.unsavedIn(place) : [];
  const mine: Required<Setup> = setup ?? { account: chat.account, model: chat.model, effort: chat.effort };
  const others = (all?.accounts ?? []).filter((a) => a !== chat.account && !all?.status?.profiles.some((p) => p.name === a && (!p.ok || (p.limited_until && Date.parse(p.limited_until) > Date.now()))));

  async function send(draft: Draft, now: boolean): Promise<boolean> {
    follow.follow();
    const sent = await attempt(() => desk.sendMessage(id, { ...draft, now, ...(setup ?? {}) }));
    if (sent) setSetup(null);
    return !!sent;
  }
  async function stop() {
    const back = await attempt(() => desk.haltChat(id));
    if (back) give(`chat-${id}`, back);
  }

  return (
    <>
      <Head
        title={chat.title}
        right={
          <button type="button" className="icon" aria-label="Close this chat" title="Close this chat" onClick={() => setClosing(true)}>
            <Icon name="close" />
          </button>
        }
      >
        {chat.project}, {chat.branch ? <>its own copy on branch {chat.branch}</> : 'its copy is being made'}
      </Head>
      <div className="scroll" ref={follow.ref}>
        <div className="col">
          <details className="told" open={told} onToggle={(e) => setTold(e.currentTarget.open)}>
            <summary>What the agent is told besides your messages</summary>
            <pre className="out">{view.told}</pre>
          </details>
          <Feed feed={view.feed} root={chat.worktree} writing={view.writing} live={busy && chat.state !== 'asking'} asks={question !== null} actions={actions} />
          {chat.queued.map((q) => (
            <div key={q.uuid} className="you waiting">
              <p>{q.text || 'A picture'}</p>
              <small>
                {busy ? 'The agent reads this at its next step.' : 'Not sent.'}{' '}
                {busy ? (
                  <button type="button" className="undo" onClick={() => void stop()}>
                    Stop and take it back
                  </button>
                ) : (
                  <button type="button" className="undo" onClick={() => void attempt(() => desk.sendMessage(id, { text: '', images: [] }))}>
                    Send it again
                  </button>
                )}
              </small>
            </div>
          ))}
          {question && <AskCard key={question.id} question={question} onAnswer={(a) => void attempt(() => desk.answerChat(id, { question: question.id, ...a }))} />}
          {chat.state === 'limit' && (
            <div className="note wrong">
              {chat.account} is at its usage limit{chat.limited_until && ` until ${clock(chat.limited_until)}`}.{' '}
              {others[0] ? (
                <button type="button" className="btn" onClick={() => setSetup({ ...mine, account: others[0] })}>
                  Go on with {others[0]}
                </button>
              ) : (
                'Send your next message after that.'
              )}
              {setup && setup.account !== chat.account && ` Your next message goes to ${setup.account}, which starts without this conversation.`}
            </div>
          )}
        </div>
      </div>
      <Composer name={`chat-${id}`} hint={busy ? 'Correct it while it works' : 'Correct it, or ask for something else'} setup={mine} onSetup={setSetup} busy={busy} onSend={send} onStop={busy ? () => void stop() : undefined} off={away ? `${folderGone(chat.project)}. The chat goes on when it is back.` : undefined} />
      {closing && (
        <Dialog label="Close this chat" onClose={() => setClosing(false)}>
          <h2>Close this chat?</h2>
          <p>Its copy of the code goes away, with every change you did not keep. What you kept stays on its branch{chat.branch && <>, {chat.branch}</>}.</p>
          {typed.length > 0 && (
            <p>
              Typed in and not saved, it goes away too: <span className="mono">{typed.join(', ')}</span>
            </p>
          )}
          <div className="row end">
            <button type="button" className="btn" onClick={() => setClosing(false)}>
              Go back
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={async () => {
                setClosing(false);
                if ((await attempt(async () => (await desk.closeChat(id), true))) === undefined) return;
                code.drop(place);
                tell('The chat is closed.');
                // They may be somewhere else by now.
                if (window.location.hash === to.chat(id)) window.location.hash = to.newChat(chat.project);
              }}
            >
              Close chat
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

const GB = 1024 ** 3;

export function NewChat({ project, onProject }: { project: string | null; onProject: (name: string) => void }) {
  const view = runner.use();
  const [setup, setSetup] = useState<Required<Setup> | null>(null);
  const [tight, setTight] = useState<{ free: number; draft: Draft } | null>(null);
  const usual = view?.usual_account ?? '';
  const mine = setup ?? { account: remembered('account') ?? usual, model: null, effort: null };
  const known = view && !view.accounts.includes(mine.account) ? { ...mine, account: usual } : mine;

  async function start(draft: Draft): Promise<boolean> {
    if (!project) return tell('Choose a project first.', true), false;
    const chat = await attempt(() => desk.createChat({ project, ...draft, ...known }));
    if (!chat) return false;
    remember('account', known.account);
    remember('project', project);
    if (parse(window.location.hash).page === 'new') window.location.hash = to.chat(chat.id);
    return true;
  }

  const projects = view?.projects ?? [];
  return (
    <>
      <Head title="New chat">The agent works in its own copy, so your files stay as they are until you keep the result</Head>
      <div className="scroll low">
        <div className="col doc">
          {view && view.link !== 'up' && (
            <div className="note wrong">
              {view.link === 'old' ? 'The runner on this Mac is older than this app, so it cannot chat yet. Restart it in Settings.' : 'The runner is not running, so no agent can start.'} <a href={to.settings}>Open Settings</a>
            </div>
          )}
          {view && !projects.length ? (
            <Empty title="No project is on this Mac yet">
              <p>Add a repository you have, here or on GitHub, or start a new project.</p>
              <div className="row center">
                <button type="button" className="btn ink" onClick={() => void attempt(async () => { const s = await desk.addRepository(); if (s) tell(s); })}>
                  Add repository…
                </button>
                <a className="btn" href={to.fromGitHub()}>
                  From GitHub…
                </a>
                <a className="btn" href={to.newProject}>
                  New project…
                </a>
              </div>
            </Empty>
          ) : (
            <fieldset>
              <legend>Which project?</legend>
              {projects.map((name) => (
                <label key={name} className="opt">
                  <input type="radio" name="project" checked={name === project} onChange={() => onProject(name)} />
                  <span>{name}</span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
      </div>
      <Composer
        name="new"
        hint="What should the agent do?"
        setup={known}
        onSetup={setSetup}
        busy={false}
        autoFocus
        onSend={async (draft) => {
          const free = await desk.freeSpace().catch(() => Infinity);
          if (free >= 5 * GB) return start(draft);
          setTight({ free, draft });
          return false;
        }}
      />
      {tight && (
        <Dialog label="Little room on the disk" onClose={() => setTight(null)}>
          <h2>Only {(tight.free / GB).toFixed(1)} GB is free on this Mac</h2>
          <p>A chat makes a copy of the project, and packages it installs can take several gigabytes more. Close chats you are done with, or free some room first.</p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setTight(null)}>
              Go back
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={async () => {
                const { draft } = tight;
                setTight(null);
                if (await start(draft)) remember('draft.new', null);
              }}
            >
              Start anyway
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
