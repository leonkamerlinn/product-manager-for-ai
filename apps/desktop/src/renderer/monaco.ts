// VS Code's editor component, in this app's colours and type.
import * as monaco from 'monaco-editor';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

export { monaco };

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
    return new EditorWorker();
  },
};

const plain = (ink: string) => Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`editorBracketHighlight.foreground${n}`, ink]));

const rules = (c: { k: string; s: string; c: string; f: string }) => [
  { token: 'keyword', foreground: c.k },
  { token: 'string', foreground: c.s },
  { token: 'comment', foreground: c.c, fontStyle: 'italic' },
  { token: 'number', foreground: c.f },
  { token: 'regexp', foreground: c.s },
  { token: 'type', foreground: c.f },
  { token: 'tag', foreground: c.k },
  { token: 'attribute.name', foreground: c.f },
  { token: 'attribute.value', foreground: c.s },
];

monaco.editor.defineTheme('desk-light', {
  base: 'vs',
  inherit: true,
  rules: rules({ k: '8a2f8f', s: '2c6e3a', c: '69727b', f: '1b5e96' }),
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#17191c',
    'editorLineNumber.foreground': '#69727b',
    'editorLineNumber.activeForeground': '#17191c',
    'editor.lineHighlightBackground': '#f6f7f8',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#cfe4f4',
    'editorWidget.background': '#f6f7f8',
    'editorWidget.border': '#dce0e4',
    focusBorder: '#1b6ca5',
    'diffEditor.insertedLineBackground': '#e3f4e6',
    'diffEditor.insertedTextBackground': '#b9e3c199',
    'diffEditor.removedLineBackground': '#fbe8e6',
    'diffEditor.removedTextBackground': '#f2c0ba99',
    'diffEditor.unchangedRegionBackground': '#eff1f3',
    'diffEditor.border': '#dce0e4',
    ...plain('#17191c'),
  },
});
monaco.editor.defineTheme('desk-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: rules({ k: 'dba0e2', s: '9ad3a4', c: '8d969e', f: '93c7ef' }),
  colors: {
    'editor.background': '#1e2022',
    'editor.foreground': '#eceef0',
    'editorLineNumber.foreground': '#8d969e',
    'editorLineNumber.activeForeground': '#eceef0',
    'editor.lineHighlightBackground': '#272a2d',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#1f4a66',
    'editorWidget.background': '#272a2d',
    'editorWidget.border': '#363a3e',
    focusBorder: '#8fcaf0',
    'diffEditor.insertedLineBackground': '#18331f',
    'diffEditor.insertedTextBackground': '#2c5d38aa',
    'diffEditor.removedLineBackground': '#40201e',
    'diffEditor.removedTextBackground': '#6e322daa',
    'diffEditor.unchangedRegionBackground': '#17191b',
    'diffEditor.border': '#363a3e',
    ...plain('#eceef0'),
  },
});

const dark = matchMedia('(prefers-color-scheme: dark)');
const dress = () => monaco.editor.setTheme(dark.matches ? 'desk-dark' : 'desk-light');
dark.addEventListener('change', dress);
dress();
// The letters are measured once: again when the app's own typeface is there.
void document.fonts.load("12.5px 'Spline Sans Mono Variable'").then(() => monaco.editor.remeasureFonts());

// One file at a time has no project around it: what it imports is not there to be checked.
const ts = monaco.typescript;
for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSuggestionDiagnostics: true });
  defaults.setCompilerOptions({ target: ts.ScriptTarget.ESNext, allowNonTsExtensions: true, jsx: ts.JsxEmit.Preserve, allowJs: true });
}

export const LOOK: monaco.editor.IEditorOptions = {
  fontFamily: "'Spline Sans Mono Variable', ui-monospace, Menlo, monospace",
  fontSize: 12.5,
  lineHeight: 20,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  smoothScrolling: false,
  renderLineHighlight: 'line',
  overviewRulerBorder: false,
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  padding: { top: 10, bottom: 20 },
  stickyScroll: { enabled: false },
  fixedOverflowWidgets: true,
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
};

const languages = new Map(monaco.languages.getLanguages().flatMap((l) => [l.id, ...(l.aliases ?? [])].map((a) => [a.toLowerCase(), l.id] as const)));

/** The language of a file, by its name. */
export function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  for (const l of monaco.languages.getLanguages()) if (l.filenames?.some((f) => f.toLowerCase() === name)) return l.id;
  // The longest ending first: .d.ts before .ts.
  for (let i = name.indexOf('.'); i >= 0; i = name.indexOf('.', i + 1)) for (const l of monaco.languages.getLanguages()) if (l.extensions?.includes(name.slice(i))) return l.id;
  return 'plaintext';
}

/** Colours the blocks of code in what an agent said. */
export async function colour(inside: HTMLElement): Promise<void> {
  for (const code of inside.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
    if (code.dataset.coloured) continue;
    const name = /language-([\w+#-]+)/.exec(code.className)?.[1]?.toLowerCase() ?? '';
    const language = languages.get(name) ?? ({ tsx: 'typescript', ts: 'typescript', jsx: 'javascript', js: 'javascript', sh: 'shell', bash: 'shell', zsh: 'shell', yml: 'yaml', py: 'python' } as Record<string, string>)[name];
    const text = code.textContent ?? '';
    if (!language || text.length > 40_000) continue;
    const html = await monaco.editor.colorize(text.replace(/\n$/, ''), language, { tabSize: 2 });
    // It changed meanwhile: it is still being written.
    if (code.textContent !== text) continue;
    code.dataset.coloured = '1';
    const shown = document.createElement('code');
    shown.className = 'coloured';
    shown.innerHTML = html;
    // Beside React's own element, which stays as it was, unseen.
    code.hidden = true;
    code.after(shown);
  }
}
