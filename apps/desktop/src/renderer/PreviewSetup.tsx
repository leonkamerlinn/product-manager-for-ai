// How a project's app starts, while no command for it is saved or the one there is does not work:
// Claude reads the project and suggests one, or the owner types it. The owner starts it, always.
import { useEffect, useState } from 'react';
import type { Place, PreviewState } from '../shared/bridge.ts';
import { attempt, desk, useSettled, keyOf } from './desk.ts';
import { Empty, Pencil } from './parts.tsx';

interface Its {
  place: Place;
  now: PreviewState;
}

/** What is in the way of a start, in words. */
export function Notes({ now }: { now: PreviewState }) {
  return (
    <>
      {now.inTheWay && <p className="note wrong">{now.inTheWay}</p>}
      {now.elsewhere.map((e) => (
        <p key={e.id} className="note wrong">
          {e.name === null ? (
            'The command goes to a database that is not on this Mac.'
          ) : (
            <>
              <code>{e.file ?? 'The command'}</code> sets <code>{e.name}</code> to a database that is not on this Mac.
            </>
          )}
        </p>
      ))}
    </>
  );
}

/** Starts the command that is shown, and no other. */
export function Start({ place, now, children }: Its & { children: string }) {
  // One that just came is read first: a click meant for what was there before starts nothing.
  const settled = useSettled(`${keyOf(place)} ${now.command}`);
  return (
    <button
      type="button"
      className="btn ink"
      disabled={!settled}
      onClick={() => void attempt(() => desk.startPreview(place, { command: now.command ?? '', anyway: now.elsewhere.map((e) => e.id), instead: now.inTheWay !== null }))}
    >
      {now.inTheWay ? 'Stop that one and start this' : now.elsewhere.length ? 'Start anyway' : children}
    </button>
  );
}

export const SetUp = ({ place, children, ink }: { place: Place; children: string; ink?: boolean }) => (
  <button type="button" className={ink ? 'btn ink' : 'btn'} onClick={() => void attempt(() => desk.setUpPreview(place))}>
    {children}
  </button>
);

const GoBack = ({ place }: { place: Place }) => (
  <button type="button" className="btn" onClick={() => void attempt(() => desk.dropPreview(place))}>
    Go back
  </button>
);

/** A command by hand. `start`: right away, when nothing is in the way. */
function ByHand({ place, now, start, onDone }: Its & { start?: boolean; onDone?: () => void }) {
  const [command, setCommand] = useState(now.command ?? '');
  const [address, setAddress] = useState(now.address ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void attempt(async () => {
          await desk.changePreview(place, { command, address });
          onDone?.();
          if (start) await desk.startPreview(place, { command: command.trim() });
        });
      }}
    >
      <label className="field">
        <span>Command</span>
        <textarea className="mono" aria-label="Command" rows={Math.min(16, command.split('\n').length)} placeholder="npm run dev" value={command} spellCheck={false} onChange={(e) => setCommand(e.target.value)} />
      </label>
      <label className="field">
        <span>
          Its page<small>Empty: the first address it prints</small>
        </span>
        <input type="text" className="mono" aria-label="Its page" placeholder="http://localhost:3000" value={address} spellCheck={false} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <div className="row end">
        {onDone && (
          <button type="button" className="btn" onClick={onDone}>
            Go back
          </button>
        )}
        <button className={start ? 'btn' : 'btn ink'} disabled={!command.trim()}>
          {start ? 'Start' : 'Use it'}
        </button>
      </div>
    </form>
  );
}

/** The project has no command. */
export function NoCommand({ place, now }: Its) {
  return (
    <div className="scroll">
      <div className="howto">
        <h2>How does {place.project} start?</h2>
        {now.said && <p className="note said">{now.said}</p>}
        <div className="row wrap">
          <SetUp place={place} ink>
            Let Claude set it up
          </SetUp>
        </div>
        <p className="muted">Claude reads the project and suggests a command. Nothing runs before you press Start.</p>
        <h3>Or type the command yourself</h3>
        <ByHand place={place} now={now} start />
        <p className="muted">It runs in the folder you are looking at. It is saved when its page is there.</p>
      </div>
    </div>
  );
}

export function Reading({ place, now, output }: Its & { output: string }) {
  return (
    <div className="starting">
      <div className="row sub">
        <Pencil />
        <span className="grow" role="status">
          Claude is reading the project
        </span>
        <button type="button" className="btn" onClick={() => void attempt(() => desk.stopPreview(place))}>
          Stop
        </button>
      </div>
      {now.output ? (
        <>
          <p className="muted note">It did not start. Claude is looking at what it printed.</p>
          <pre className="term" tabIndex={0}>
            {output}
          </pre>
        </>
      ) : (
        <Empty title="Finding out how it starts">
          <p>Claude only reads. It starts nothing, and changes nothing. This takes up to a minute, seldom longer.</p>
        </Empty>
      )}
    </div>
  );
}

/** A command that waits for Start. */
export function Found({ place, now }: Its) {
  const [changing, setChanging] = useState(false);
  const s = now.suggested;
  useEffect(() => setChanging(false), [s?.command]);
  if (!s) return null;
  if (changing) return <Changing place={place} now={now} onDone={() => setChanging(false)} />;
  return (
    <div className="scroll">
      <div className="howto">
        <h2>{s.summary ? 'Claude found this' : 'Your command'}</h2>
        {s.summary && <p>{s.summary}</p>}
        <dl>
          {s.creates.length > 0 && (
            <>
              <dt>Will create</dt>
              <dd>
                {s.creates.map((c) => (
                  <div key={c}>{c}</div>
                ))}
              </dd>
            </>
          )}
          <dt>Opens</dt>
          <dd>{s.address ? <span className="mono">{s.address}</span> : 'The first address it prints'}</dd>
          <dt>Command</dt>
          <dd>
            <pre className="command" tabIndex={0}>
              {s.command}
            </pre>
          </dd>
        </dl>
        {s.sharesDatabase && <p className="note">{"All copies of this project use this database, yours and the agents'."}</p>}
        {s.marks.map((m) => (
          <p key={m} className="note wrong">
            {m}
          </p>
        ))}
        <Notes now={now} />
        {now.said && <p className="note wrong">{now.said}</p>}
        <div className="row wrap">
          <Start place={place} now={now}>
            Start
          </Start>
          <button type="button" className="btn" onClick={() => setChanging(true)}>
            Change
          </button>
          <GoBack place={place} />
        </div>
        {now.saved && <p className="muted">Your saved command stays until this one worked.</p>}
      </div>
    </div>
  );
}

export function Changing({ place, now, onDone }: Its & { onDone: () => void }) {
  return (
    <div className="scroll">
      <div className="howto">
        <h2>Change the command</h2>
        <ByHand place={place} now={now} onDone={onDone} />
      </div>
    </div>
  );
}

/** Not running: what to do about a command that is not saved, or about one that is. */
export function Ended({ place, now, onChange }: Its & { onChange: () => void }) {
  return (
    <div className="ended">
      <p className="note">{now.said ?? 'The command ended. This is what it said last.'}</p>
      <Notes now={now} />
      <div className="row wrap">
        <Start place={place} now={now}>
          Start again
        </Start>
        {now.suggested ? (
          <>
            <button type="button" className="btn" onClick={onChange}>
              Change
            </button>
            <SetUp place={place}>Let Claude fix it</SetUp>
            <GoBack place={place} />
          </>
        ) : (
          <SetUp place={place}>Set up again…</SetUp>
        )}
      </div>
    </div>
  );
}
