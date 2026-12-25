// VS Code's editor for one open file. Its text lives in code.ts; here it is shown.
import { useEffect, useRef } from 'react';
import type { Place } from '../shared/bridge.ts';
import { modelOf } from './code.ts';
import { keyOf } from './desk.ts';
import { LOOK, monaco } from './monaco.ts';

/** Where each file was looked at, for coming back to it. */
const views = new Map<string, monaco.editor.ICodeEditorViewState>();
const nameOf = (place: Place, path: string) => `${keyOf(place)}:${path}`;
export const forgetView = (place: Place, path: string) => void views.delete(nameOf(place, path));

export function Editor({ place, path, line }: { place: Place; path: string; line: { n: number; key: number } | null }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const model = modelOf(place, path);
  const name = nameOf(place, path);

  useEffect(() => {
    const made = monaco.editor.create(host.current!, { ...LOOK, model: null, automaticLayout: true, lineNumbersMinChars: 4, wordWrap: 'off', bracketPairColorization: { enabled: false } });
    editor.current = made;
    return () => {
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
    made.focus();
    return () => {
      const now = made.saveViewState();
      if (now) views.set(name, now);
    };
  }, [model, name, path]);

  useEffect(() => {
    const made = editor.current;
    if (!line || !made) return;
    made.setPosition({ lineNumber: line.n, column: 1 });
    made.revealLineInCenter(line.n);
    made.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line?.key]);

  return <div ref={host} className="code" />;
}
