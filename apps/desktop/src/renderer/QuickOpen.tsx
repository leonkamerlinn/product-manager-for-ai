// ⌘P: a file by a few of its letters.
import { useEffect, useMemo, useState } from 'react';
import type { Place } from '../shared/bridge.ts';
import { attempt, desk } from './desk.ts';
import { rank, type Ranked } from './fuzzy.ts';
import { Dialog } from './parts.tsx';
import { look } from './view.ts';

function Name({ found }: { found: Ranked }) {
  const at = new Set(found.at);
  const cut = found.path.lastIndexOf('/') + 1;
  const letters = (from: number, to: number) => [...found.path.slice(from, to)].map((c, i) => (at.has(from + i) ? <b key={i}>{c}</b> : c));
  return (
    <>
      <span>{letters(cut, found.path.length)}</span>
      <small className="muted">{letters(0, Math.max(0, cut - 1))}</small>
    </>
  );
}

export function QuickOpen({ place, onClose }: { place: Place; onClose: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [typed, setTyped] = useState('');
  const [on, setOn] = useState(0);
  useEffect(() => void attempt(() => desk.allFiles(place)).then((f) => setFiles(f ?? [])), []); // eslint-disable-line react-hooks/exhaustive-deps
  // `session.ts:12` goes to the line.
  const [words, line] = typed.split(':');
  const found = useMemo(() => rank(files ?? [], words), [files, words]);
  const open = (r: Ranked | undefined) => {
    if (!r) return;
    onClose();
    look(r.path, 'files', Number(line) || undefined);
  };
  return (
    <Dialog label="Open file" className="quick" onClose={onClose}>
      <input
        type="text"
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="quick-list"
        aria-activedescendant={found[on] ? `quick-${on}` : undefined}
        aria-label="Name of the file"
        placeholder={`Open a file of ${place.project}`}
        spellCheck={false}
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setOn(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            // The list closes and the button used before has the focus again: the key must not press that.
            e.preventDefault();
            open(found[on]);
          }
          const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const next = Math.min(Math.max(on + step, 0), found.length - 1);
          setOn(next);
          document.getElementById(`quick-${next}`)?.scrollIntoView({ block: 'nearest' });
        }}
      />
      <ul id="quick-list" role="listbox" aria-label="Files">
        {found.map((r, i) => (
          <li key={r.path} id={`quick-${i}`} role="option" aria-selected={i === on} onPointerMove={() => setOn(i)} onClick={() => open(r)}>
            <Name found={r} />
          </li>
        ))}
        {files && !found.length && <li className="muted">No file is called that.</li>}
      </ul>
    </Dialog>
  );
}
