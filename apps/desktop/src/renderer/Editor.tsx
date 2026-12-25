// VS Code's editor for one open file. Its text lives in code.ts; here it is shown.
import { useEffect, useRef } from 'react';
import type { Place } from '../shared/bridge.ts';
import { modelOf } from './code.ts';
import { keyOf } from './desk.ts';
import { LOOK, monaco } from './monaco.ts';
import { takesKeyboard, turns } from './view.ts';

/** Where each file was looked at, for coming back to it. */
const views = new Map<string, monaco.editor.ICodeEditorViewState>();
const nameOf = (place: Place, path: string) => `${keyOf(place)}:${path}`;
export const forgetView = (place: Place, path: string) => void views.delete(nameOf(place, path));

export function Editor({ place, path, line }: { place: Place; path: string; line: { n: number; key: number } | null }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  /** Keeps where the file was looked at. Asked for before the editor is gone. */
  const keep = useRef<(() => void) | null>(null);
  const model = modelOf(place, path);
  const name = nameOf(place, path);
  const turn = turns.use();

  useEffect(() => {
    const made = monaco.editor.create(host.current!, { ...LOOK, model: null, automaticLayout: true, lineNumbersMinChars: 4, wordWrap: 'off', bracketPairColorization: { enabled: false } });
    editor.current = made;
    return () => {
      keep.current?.();
      editor.current = null;
      made.dispose();
    };
  }, []);

  useEffect(() => {
    const made = editor.current;
    if (!made || !model) return;
    made.setModel(model);
    made.updateOptions({ wordWrap: model.getLanguageId() === 'markdown' ? 'on' : 'off', ariaLabel: path });
    const was = views.get(name);
    if (was) made.restoreViewState(was);
    const save = () => {
      keep.current = null;
      const now = made.saveViewState();
      if (now) views.set(name, now);
    };
    keep.current = save;
    // Not a second time when the whole editor went first.
    return () => void (keep.current === save && save());
  }, [model, name, path]);
  useEffect(() => {
    if (model && takesKeyboard('editor')) editor.current?.focus();
  }, [model, turn]);

  useEffect(() => {
    const made = editor.current;
    if (!line || !made) return;
    made.setPosition({ lineNumber: line.n, column: 1 });
    made.revealLineInCenter(line.n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line?.key]);

  return <div ref={host} className="code" />;
}
