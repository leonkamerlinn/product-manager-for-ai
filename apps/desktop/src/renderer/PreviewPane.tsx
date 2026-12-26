// The project's own app, started in the folder that is looked at. Its page lies over this one, in
// the place this part keeps free for it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Place, PreviewState } from '../shared/bridge.ts';
import { give } from './Composer.tsx';
import { attempt, desk, keyOf, tell, useDesk } from './desk.ts';
import { Empty, Icon, over } from './parts.tsx';
import { to } from './route.ts';

// Colours and other signs for a terminal, which this is not.
// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, '').replace(/[^\n]*\r(?!\n)/g, '').replace(/\r/g, '');

export function PreviewPane({ place, chat, visible }: { place: Place; chat: number | null; visible: boolean }) {
  const key = keyOf(place);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [command, setCommand] = useState('');
  const covered = over.use() > 0;
  const site = useRef<HTMLDivElement>(null);
  const running = preview?.state === 'running';

  useEffect(() => {
    let gone = false;
    setPreview(null);
    void attempt(() => desk.preview(place)).then((p) => !gone && p && setPreview(p));
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useDesk((e) => {
    if (e.type !== 'preview' || keyOf(e.place) !== key) return;
    setPreview(e.preview.state === 'off' && !e.preview.command ? { ...e.preview, state: 'none' } : e.preview);
  });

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
  if (preview.state === 'none')
    return (
      <Empty title={`How does ${place.project} start?`}>
        <p>Give the command that starts its app on this Mac. It runs in the folder you are looking at, and the page it serves shows here.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void attempt(async () => {
              await desk.changePreview(place, { command, address: null });
              await desk.startPreview(place, { command: command.trim() });
            });
          }}
        >
          <input type="text" className="mono" aria-label="Command that starts the app" placeholder="npm run dev" value={command} spellCheck={false} onChange={(e) => setCommand(e.target.value)} />
          <button className="btn ink" disabled={!command.trim()}>
            Save and start
          </button>
        </form>
      </Empty>
    );
  if (!running)
    return (
      <div className="starting">
        <div className="row sub">
          <span className="grow mono cut">{preview.command}</span>
          {preview.state === 'starting' ? (
            <button type="button" className="btn" onClick={() => void attempt(() => desk.stopPreview(place))}>
              Stop
            </button>
          ) : (
            <button type="button" className="btn ink" onClick={() => void attempt(() => desk.startPreview(place, { command: preview.command ?? '' }))}>
              {preview.state === 'ended' ? 'Start again' : 'Start the app'}
            </button>
          )}
        </div>
        {preview.state === 'off' ? (
          <Empty title="The app is not running">
            <p>
              It starts in {place.chat !== undefined || place.task !== undefined ? "the agent's copy, so you see its changes" : 'your own folder'}. You can change the command in <a href={to.settings}>Settings</a>.
            </p>
          </Empty>
        ) : (
          <>
            <p className="muted note">{preview.state === 'ended' ? 'The command ended. This is what it said last.' : 'Waiting for it to say its address.'}</p>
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
      <div ref={site} className="site" />
    </div>
  );
}
