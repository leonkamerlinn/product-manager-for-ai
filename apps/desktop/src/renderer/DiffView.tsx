// A file as it was and as it is, in one column or in two.
import { useEffect, useRef } from 'react';
import type { Pair } from '../shared/bridge.ts';
import { LOOK, languageOf, monaco } from './monaco.ts';

let count = 0;

/** Not at once: a comparison that is under way still reads them. */
const letGo = (...models: (monaco.editor.ITextModel | undefined)[]) => void setTimeout(() => models.forEach((m) => m?.dispose()), 5000);

interface Shown {
  path: string;
  pair: Pair;
  sideBySide: boolean;
  /** How the rule beside the changes is drawn. */
  drawn: 'draft' | 'kept';
}

export function DiffView(p: Shown) {
  // A new file, or one that is gone: there is nothing beside it to compare with.
  return p.pair.before === null || p.pair.after === null ? <Whole {...p} /> : <Both {...p} />;
}

function Whole({ path, pair, drawn }: Shown) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const text = pair.after ?? pair.before ?? '';
  const sign = pair.after === null ? 'delete' : 'insert';
  useEffect(() => {
    const made = monaco.editor.create(host.current!, { ...LOOK, model: null, readOnly: true, automaticLayout: true, lineNumbersMinChars: 4, lineDecorationsWidth: 14, renderLineHighlight: 'none', bracketPairColorization: { enabled: false } });
    editor.current = made;
    return () => {
      editor.current = null;
      made.getModel()?.dispose();
      made.dispose();
    };
  }, []);
  useEffect(() => {
    const made = editor.current!;
    const old = made.getModel();
    const model = monaco.editor.createModel(text, languageOf(path), monaco.Uri.from({ scheme: 'diff', authority: String(++count), path: `/whole/${path}` }));
    const top = made.getScrollTop();
    made.setModel(model);
    if (old?.uri.path === model.uri.path) made.setScrollTop(top);
    old?.dispose();
    // The empty line after the last line end is none of its lines.
    const last = Math.max(1, model.getLineCount() - (text.endsWith('\n') ? 1 : 0));
    if (text) made.createDecorationsCollection([{ range: new monaco.Range(1, 1, last, 1), options: { isWholeLine: true, className: `line-${sign}`, marginClassName: `gutter-${sign}` } }]);
  }, [path, text, sign]);
  return <div ref={host} className={`diff ${drawn}`} aria-label={`Changes in ${path}`} />;
}

function Both({ path, pair, sideBySide, drawn }: Shown) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const shown = useRef<{ path: string; before: monaco.editor.ITextModel; after: monaco.editor.ITextModel } | null>(null);

  useEffect(() => {
    const made = monaco.editor.createDiffEditor(host.current!, {
      ...LOOK,
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      hideUnchangedRegions: { enabled: true, contextLineCount: 4, minimumLineCount: 4 },
      renderSideBySideInlineBreakpoint: 0,
      useInlineViewWhenSpaceIsLimited: false,
      renderOverviewRuler: false,
      lineNumbersMinChars: 4,
      lineDecorationsWidth: 14,
      bracketPairColorization: { enabled: false },
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      diffWordWrap: 'off',
      accessibilityVerbose: false,
    });
    editor.current = made;
    return () => {
      editor.current = null;
      made.dispose();
      letGo(shown.current?.before, shown.current?.after);
      shown.current = null;
    };
  }, []);

  useEffect(() => editor.current?.updateOptions({ renderSideBySide: sideBySide }), [sideBySide]);

  useEffect(() => {
    const made = editor.current;
    if (!made) return;
    const [before, after] = [pair.before ?? '', pair.after ?? ''];
    if (shown.current?.path === path) {
      // The agent goes on with the file: the place that is looked at stays.
      if (shown.current.before.getValue() !== before) shown.current.before.setValue(before);
      if (shown.current.after.getValue() !== after) shown.current.after.setValue(after);
      return;
    }
    const old = shown.current;
    const language = languageOf(path);
    const model = (text: string, side: string) => monaco.editor.createModel(text, language, monaco.Uri.from({ scheme: 'diff', authority: String(++count), path: `/${side}/${path}` }));
    shown.current = { path, before: model(before, 'before'), after: model(after, 'after') };
    made.setModel({ original: shown.current.before, modified: shown.current.after });
    letGo(old?.before, old?.after);
    const first = made.onDidUpdateDiff(() => {
      first.dispose();
      const line = made.getLineChanges()?.[0]?.modifiedStartLineNumber;
      if (line) made.getModifiedEditor().revealLineInCenterIfOutsideViewport(line);
    });
    return () => first.dispose();
  }, [path, pair]);

  return <div ref={host} className={`diff ${drawn}`} aria-label={`Changes in ${path}`} />;
}
