// The project's own app, started in the folder that is looked at. Its page lies over this one, in
// the place this part keeps free for it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Place, PreviewState } from '../shared/bridge.ts';
import { give } from './Composer.tsx';
import { attempt, desk, isOwn, keyOf, soon, tell, useDesk } from './desk.ts';
import { Empty, Icon, over } from './parts.tsx';
import { Changing, Ended, Found, NoCommand, Notes, Reading, SetUp, Start } from './PreviewSetup.tsx';
import { to } from './route.ts';

// Colours and other signs for a terminal, which this is not.
// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, '').replace(/[^\n]*\r(?!\n)/g, '').replace(/\r/g, '');

export function PreviewPane({ place, chat, visible }: { place: Place; chat: number | null; visible: boolean }) {
  const key = keyOf(place);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const covered = over.use() > 0;
  const site = useRef<HTMLDivElement>(null);
  const running = preview?.state === 'running';

  const look = useRef(() => {});
  useEffect(() => {
    let gone = false;
    setPreview(null);
    const ask = () => void attempt(() => desk.preview(place)).then((p) => !gone && p && setPreview(p));
    look.current = soon(() => !gone && ask(), 100);
    ask();
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useDesk((e) => {
    if (e.type === 'preview' && keyOf(e.place) === key) setPreview(e.preview);
    // The settings changed, or a file: the command may be another one, and so may what is in its way.
    else if ((e.type === 'state' || (e.type === 'files' && keyOf(e.place) === key)) && (preview?.state === 'none' || preview?.state === 'off' || preview?.state === 'found' || preview?.state === 'ended')) look.current();
  });
  useEffect(() => setChanging(false), [preview?.state]);

  useLayoutEffect(() => {
    const el = site.current;
    if (!el || !running || !visible || covered) return;
    const put = () => {
      const r = el.getBoundingClientRect();
      void desk.showPreview(place, { x: r.x, y: r.y, width: r.width, height: r.height });
    };
    put();
    const watch = new ResizeObserver(put);
    watch.observe(el);
    window.addEventListener('resize', put);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', put);
      void desk.showPreview(place, null).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, running, visible, covered]);

  if (!preview) return <div className="empty" />;
  if (preview.state === 'none') return <NoCommand place={place} now={preview} />;
  if (preview.state === 'reading') return <Reading place={place} now={preview} output={plain(preview.output)} />;
  if (preview.state === 'found') return <Found place={place} now={preview} />;
  if (changing) return <Changing place={place} now={preview} onDone={() => setChanging(false)} />;
  if (!running)
    return (
      <div className="starting">
        <div className="row sub">
          <span className="grow mono cut" title={preview.command ?? undefined}>
            {preview.command}
          </span>
          {preview.state === 'starting' && (
            <button type="button" className="btn" onClick={() => void attempt(() => desk.stopPreview(place))}>
              Stop
            </button>
          )}
        </div>
        {preview.state === 'off' ? (
          <Empty title="The app is not running">
            <p>
              It starts in {place.chat !== undefined || place.task !== undefined ? "the agent's copy, so you see its changes" : isOwn(place) ? 'your own folder' : 'this worktree'}. You can change the command in <a href={to.settings}>Settings</a>.
            </p>
            {preview.said && <p className="note wrong">{preview.said}</p>}
            <Notes now={preview} />
            <div className="row wrap">
              <Start place={place} now={preview}>
                Start the app
              </Start>
              <SetUp place={place}>Set up again…</SetUp>
            </div>
          </Empty>
        ) : (
          <>
            {preview.state === 'ended' ? <Ended place={place} now={preview} onChange={() => setChanging(true)} /> : <p className="muted note">{preview.address ? `Waiting for ${preview.address} to answer.` : 'Waiting for it to say its address.'}</p>}
            <pre className="term" tabIndex={0}>
              {plain(preview.output)}
            </pre>
          </>
        )}
      </div>
    );
  return (
    <div className="preview">
      <div className="addr">
        <button type="button" className="icon" aria-label="Load the page again" title="Load the page again" onClick={() => void attempt(() => desk.reloadPreview(place))}>
          <Icon name="again" />
        </button>
        <form
          className="grow"
          onSubmit={(e) => {
            e.preventDefault();
            if (address?.trim()) void attempt(() => desk.goPreview(place, address.trim()));
            setAddress(null);
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <input type="text" aria-label="Address" spellCheck={false} value={address ?? (preview.url ?? '').replace(/^http:\/\//, '')} onFocus={(e) => e.target.select()} onChange={(e) => setAddress(e.target.value)} onBlur={() => setAddress(null)} />
        </form>
        {chat !== null && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              void attempt(async () => {
                give(`chat-${chat}`, { text: '', images: [await desk.previewPicture(place)] });
                tell('The picture is in your message.');
              })
            }
          >
            Picture to the chat
          </button>
        )}
        <button type="button" className="btn" onClick={() => void desk.openLink(preview.url ?? '')}>
          Open in browser
        </button>
        <button type="button" className="btn" onClick={() => void attempt(() => desk.stopPreview(place))}>
          Stop
        </button>
      </div>
      {preview.suggested && (!preview.answered || preview.said) && (
        <div className="row sub wrap">
          <span className="grow">{preview.said ?? (preview.status === null ? 'Its page has not answered yet. The command is saved when it does.' : `The page answers with an error (${preview.status}).`)}</span>
          <button type="button" className="btn" onClick={() => void attempt(() => desk.keepPreview(place))}>
            Keep this command
          </button>
          {!preview.answered && <SetUp place={place}>Let Claude fix it</SetUp>}
        </div>
      )}
      <div ref={site} className="site" />
    </div>
  );
}
