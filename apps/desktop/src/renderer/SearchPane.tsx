// Words, looked for in every file git knows about.
import { useEffect, useRef, useState } from 'react';
import type { Found, FoundLine, Place, SearchOptions } from '../shared/bridge.ts';
import { desk } from './desk.ts';
import { takesKeyboard, turns } from './view.ts';

/** Kept while the window shows something else. */
let last: { words: string; options: SearchOptions } = { words: '', options: {} };

function Line({ line }: { line: FoundLine }) {
  const parts: React.ReactNode[] = [];
  let from = 0;
  // Without the spaces it begins with.
  const lead = line.text.length - line.text.trimStart().length;
  from = Math.min(lead, line.at[0]?.[0] ?? lead);
  for (const [a, b] of line.at) {
    if (a > from) parts.push(line.text.slice(from, a));
    parts.push(<b key={a}>{line.text.slice(a, b)}</b>);
    from = b;
  }
  parts.push(line.text.slice(from));
  return <>{parts}</>;
}

export function SearchPane({ place, onOpen }: { place: Place; onOpen: (path: string, line: number) => void }) {
  const [words, setWords] = useState(last.words);
  const [options, setOptions] = useState(last.options);
  const [found, setFound] = useState<Found | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const turn = turns.use();
  useEffect(() => {
    if (takesKeyboard('search')) box.current?.select();
  }, [turn]);
  useEffect(() => {
    last = { words, options };
    if (!words) {
      setFound(null);
      setWrong(null);
      return;
    }
    let gone = false;
    const timer = setTimeout(() => {
      desk.search(place, words, options).then(
        (f) => {
          if (gone || !f) return;
          setFound(f);
          setWrong(null);
        },
        (e: Error) => !gone && setWrong(e.message),
      );
    }, 180);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words, options]);
  const count = found?.files.reduce((n, f) => n + f.lines.length, 0) ?? 0;
  const flip = (name: 'case' | 'word' | 'regex', label: string, sign: string) => (
    <button type="button" className="flip" aria-pressed={!!options[name]} title={label} aria-label={label} onClick={() => setOptions({ ...options, [name]: !options[name] })}>
      {sign}
    </button>
  );
  return (
    <div className="search">
      <input ref={box} type="text" aria-label="Search the project" placeholder="Search the project" value={words} spellCheck={false} onChange={(e) => setWords(e.target.value)} />
      <div className="row">
        <input type="text" className="grow" aria-label="Only in files like" placeholder="In files, such as *.ts" value={options.include ?? ''} spellCheck={false} onChange={(e) => setOptions({ ...options, include: e.target.value || undefined })} />
        {flip('case', 'Capitals matter', 'Aa')}
        {flip('word', 'Whole words', 'ab')}
        {flip('regex', 'Regular expression', '.*')}
      </div>
      <p className="muted" role="status">
        {wrong ?? (found ? `${count}${found.cut ? ' or more' : ''} in ${found.files.length} ${found.files.length === 1 ? 'file' : 'files'}` : '')}
      </p>
      <div className="results">
        {found?.files.map((f) => (
          <section key={f.path}>
            <h3 title={f.path}>
              {f.path.slice(f.path.lastIndexOf('/') + 1)} <small>{f.path.split('/').slice(0, -1).join('/')}</small>
            </h3>
            {f.lines.map((l, i) => (
              <button key={i} type="button" onClick={() => onOpen(f.path, l.n)}>
                <i>{l.n}</i>
                <span className="mono cut">
                  <Line line={l} />
                </span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
