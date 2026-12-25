// Shells in the folder that is looked at. They go on while the window shows something else.
import { useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { Place } from '../shared/bridge.ts';
import { attempt, desk, keyOf, onDesk, useDesk } from './desk.ts';
import { Icon } from './parts.tsx';
import { takesKeyboard, toPart, turns } from './view.ts';

const colours = (dark: boolean) =>
  dark
    ? { background: '#1e2022', foreground: '#eceef0', cursor: '#eceef0', cursorAccent: '#1e2022', selectionBackground: '#1f4a66', black: '#363a3e', red: '#f3a89f', green: '#8fd79c', yellow: '#e6c84a', blue: '#8fcaf0', magenta: '#dba0e2', cyan: '#7fd0cf', white: '#d5d9dd', brightBlack: '#8d969e', brightRed: '#ffc1b9', brightGreen: '#adeab7', brightYellow: '#ffe45e', brightBlue: '#b5defa', brightMagenta: '#ecc2f1', brightCyan: '#a6e6e5', brightWhite: '#ffffff' }
    : { background: '#ffffff', foreground: '#17191c', cursor: '#17191c', cursorAccent: '#ffffff', selectionBackground: '#cfe4f4', black: '#17191c', red: '#a5281b', green: '#1b6b2d', yellow: '#7a5c00', blue: '#1b5e96', magenta: '#8a2f8f', cyan: '#0f6e6d', white: '#59616a', brightBlack: '#69727b', brightRed: '#c23a2b', brightGreen: '#2c8a41', brightYellow: '#8f6e00', brightBlue: '#1b6ca5', brightMagenta: '#a445a9', brightCyan: '#168583', brightWhite: '#17191c' };

/** After our own, the fonts a prompt's little pictures come from, where the owner has one of them. */
const FONTS = ["'Spline Sans Mono Variable'", 'ui-monospace', 'Menlo', "'MesloLGS NF'", "'Symbols Nerd Font Mono'", "'FiraCode Nerd Font Mono'", "'FiraCode Nerd Font'", "'JetBrainsMono Nerd Font'", "'Hack Nerd Font'", 'monospace'].join(', ');

/** Those whose output a window has answered already. */
const answered = new Set<number>();

function Shell({ id, visible }: { id: number; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const kept = useRef<{ term: Terminal; fit: FitAddon } | null>(null);

  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const term = new Terminal({ fontFamily: FONTS, fontSize: 12.5, lineHeight: 1.35, cursorBlink: true, scrollback: 5000, macOptionIsMeta: true, theme: colours(dark.matches), minimumContrastRatio: 4.5 });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon((_e, url) => void desk.openLink(url)));
    term.open(host.current!);
    kept.current = { term, fit };
    const dress = () => (term.options.theme = colours(dark.matches));
    dark.addEventListener('change', dress);
    // What comes while the text so far is fetched is in that text too, or after it: kept in order.
    let before: string[] | null = [];
    const off = onDesk((e) => {
      if (e.type !== 'terminal' || e.id !== id) return;
      if (before) before.push(e.text);
      else term.write(e.text);
    });
    void desk.terminalOutput(id).then((text) => {
      const late = before?.join('') ?? '';
      before = null;
      // The end of what is there may be the beginning of what was told meanwhile.
      let same = Math.min(late.length, text.length);
      while (same > 0 && !text.endsWith(late.slice(0, same))) same--;
      // A program asks the terminal things (where is the cursor?), and the answer is typed for it. What
      // is only shown again was answered then: a second answer would land in the shell as if typed.
      const again = answered.has(id);
      answered.add(id);
      if (!again) type();
      term.write(text + late.slice(same), again ? type : undefined);
    });
    const type = () => void term.onData((text) => void desk.typeTerminal(id, text));
    term.onResize(({ cols, rows }) => void desk.sizeTerminal(id, cols, rows));
    const watch = new ResizeObserver(() => host.current?.offsetWidth && fit.fit());
    watch.observe(host.current!);
    void document.fonts.load("12.5px 'Spline Sans Mono Variable'").then(() => {
      if (kept.current?.term !== term) return;
      term.options.fontFamily = `${term.options.fontFamily} `;
      if (host.current?.offsetWidth) fit.fit();
    });
    return () => {
      kept.current = null;
      dark.removeEventListener('change', dress);
      off();
      watch.disconnect();
      term.dispose();
    };
  }, [id]);
  const turn = turns.use();
  useEffect(() => {
    if (!visible) return;
    kept.current?.fit.fit();
    // A shell comes up late, and beside every new chat: what is typed there must not land in it.
    if (takesKeyboard('terminal')) kept.current?.term.focus();
  }, [visible, turn]);
  return <div ref={host} className="shell" hidden={!visible} aria-label={`Terminal ${id}`} />;
}

export function TerminalPane({ place, visible }: { place: Place; visible: boolean }) {
  const key = keyOf(place);
  const [ids, setIds] = useState<{ key: string; ids: number[] }>({ key: '', ids: [] });
  const [current, setCurrent] = useState<number | null>(null);
  const opening = useRef(false);

  async function open() {
    if (opening.current) return;
    opening.current = true;
    const id = await attempt(() => desk.openTerminal(place, 100, 30));
    opening.current = false;
    if (!id) return;
    setIds((was) => ({ key, ids: [...(was.key === key ? was.ids : []), id] }));
    setCurrent(id);
  }
  // The first one opens by itself, once the terminal is looked at.
  useEffect(() => {
    if (!visible || ids.key === key) return;
    void attempt(() => desk.terminals(place)).then((there) => {
      if (!there) return;
      setIds({ key, ids: there });
      setCurrent(there.at(-1) ?? null);
      if (!there.length) void open();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, visible]);
  const gone = (id: number) => {
    setIds((was) => ({ ...was, ids: was.ids.filter((i) => i !== id) }));
    setCurrent((was) => (was === id ? (ids.ids.filter((i) => i !== id).at(-1) ?? null) : was));
  };
  useDesk((e) => e.type === 'terminal-end' && gone(e.id));

  const mine = ids.key === key ? ids.ids : [];
  return (
    <div className="terminals">
      <div className="row sub">
        <div className="otabs" role="tablist" aria-label="Terminals">
          {mine.map((id, i) => (
            <span key={id} data-on={id === current}>
              <button type="button" role="tab" aria-selected={id === current} onClick={() => (toPart('terminal'), setCurrent(id))}>
                Terminal {i + 1}
              </button>
              <button
                type="button"
                className="shut"
                aria-label={`Close terminal ${i + 1}`}
                onClick={() => {
                  void desk.closeTerminal(id);
                  gone(id);
                }}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
        </div>
        <button type="button" className="icon" aria-label="New terminal" title="New terminal" onClick={() => (toPart('terminal'), void open())}>
          <Icon name="plus" />
        </button>
      </div>
      {mine.map((id) => (
        <Shell key={id} id={id} visible={visible && id === current} />
      ))}
      {ids.key === key && !mine.length && (
        <div className="empty">
          <p>No terminal is open.</p>
          <button type="button" className="btn" onClick={() => (toPart('terminal'), void open())}>
            Open one
          </button>
        </div>
      )}
    </div>
  );
}
