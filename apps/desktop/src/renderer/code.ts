// The files open in the editor, with Monaco's own model behind each.
import { useSyncExternalStore } from 'react';
import type { Place } from '../shared/bridge.ts';
import { desk, keyOf, onDesk } from './desk.ts';
import { languageOf, monaco } from './monaco.ts';
import { openFiles, type Box, type OpenIn } from './openFiles.ts';

const models = new WeakMap<Box, monaco.editor.ITextModel>();
let count = 0;

function box(_key: string, path: string, text: string): Box {
  // A number of its own: a file can be closed and opened again before its old model is gone.
  const uri = monaco.Uri.from({ scheme: 'desk', authority: String(++count), path: `/${path}` });
  const model = monaco.editor.createModel(text, languageOf(path), uri);
  const made: Box = {
    // With the mark some files begin with, so a save gives the same bytes back.
    text: () => model.getValue(undefined, true),
    version: () => model.getAlternativeVersionId(),
    // As an edit: the cursor stays where it is, and undo brings the text before back.
    set: (next) => {
      if (next === model.getValue(undefined, true)) return;
      model.pushStackElement();
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next.replace(/^\uFEFF/, '') }], () => null);
      model.pushStackElement();
    },
    onChange: (fn) => void model.onDidChangeContent(fn),
    dispose: () => model.dispose(),
  };
  models.set(made, model);
  return made;
}

export const code = openFiles({ read: (p, path) => desk.read(p, path), write: (p, path, text, stamp) => desk.write(p, path, text, stamp), box });

export function modelOf(place: Place, path: string): monaco.editor.ITextModel | null {
  const b = code.box(place, path);
  return b ? (models.get(b) ?? null) : null;
}

export const useOpen = (place: Place): OpenIn => useSyncExternalStore(code.subscribe, () => code.of(place));

let told = '';
code.subscribe(() => {
  const names = code.unsaved();
  if (names.join('\n') === told) return;
  told = names.join('\n');
  void desk.unsaved(names);
});

/** Something changed in this place's folder: a file, a commit, what an agent does. */
export function onPlace(place: Place, fn: () => void): () => void {
  const key = keyOf(place);
  return onDesk((e) => {
    if ((e.type === 'files' && keyOf(e.place) === key) || (e.type === 'chat' && e.id === place.chat) || (e.type === 'state' && place.task !== undefined)) fn();
  });
}
onDesk((e) => e.type === 'files' && void code.refresh(e.place));
