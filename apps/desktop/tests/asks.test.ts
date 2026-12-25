import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wants } from '../src/renderer/asks.ts';

const all = (tool: string, input: Record<string, unknown>) => {
  const w = wants({ tool, input });
  return [w.body, w.why, ...w.rest.map(([name, value]) => `${name}: ${value}`)].join('\n');
};

test('a command is there with everything that changes how it runs', () => {
  const w = wants({ tool: 'Bash', input: { command: 'npm test', description: 'Run the tests', timeout: 600000, run_in_background: true } });
  assert.deepEqual(w, { words: 'The agent asks: may it run this?', body: 'npm test', why: 'Run the tests', rest: [['timeout', '600000'], ['run_in_background', 'true']] });
});

test('an edit shows what goes and what comes', () => {
  const w = wants({ tool: 'Edit', input: { file_path: '/a/b.ts', old_string: 'if (ok)\n  go()', new_string: 'go()', replace_all: true } });
  assert.equal(w.body, '/a/b.ts\n\n- if (ok)\n-   go()\n+ go()');
  assert.deepEqual(w.rest, [['replace_all', 'true']]);
});

test('each edit of several is there', () => {
  const w = wants({ tool: 'MultiEdit', input: { file_path: 'b.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: '', replace_all: true }] } });
  assert.equal(w.body, 'b.ts\n\n- a\n+ b\n\n- c\nreplace_all: true');
});

test('a new file and a notebook cell say what is written, and where', () => {
  assert.equal(wants({ tool: 'Write', input: { file_path: 'n.md', content: 'One\nTwo\n' } }).body, 'n.md\n\n+ One\n+ Two');
  const cell = wants({ tool: 'NotebookEdit', input: { notebook_path: 'n.ipynb', cell_id: 'c3', edit_mode: 'delete', new_source: '' } });
  assert.equal(cell.body, 'n.ipynb');
  assert.deepEqual(cell.rest, [['cell_id', 'c3'], ['edit_mode', 'delete'], ['new_source', '""']]);
});

test('nothing of an input is left out, whatever the tool is', () => {
  for (const tool of ['Bash', 'Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'WebFetch', 'ExitPlanMode', 'mcp__pm__add_note', 'Other']) {
    const input = { command: 'c-1', file_path: 'f-2', url: 'u-3', prompt: 'p-4', plan: 'l-5', description: 'd-6', odd: { deep: ['o-7'] }, content: 8, edits: 'e-9', old_string: 'x-10' };
    const said = all(tool, input);
    for (const part of ['c-1', 'f-2', 'u-3', 'p-4', 'l-5', 'd-6', 'o-7', '8', 'e-9', 'x-10']) assert.ok(said.includes(part), `${tool} hides ${part}:\n${said}`);
  }
});

test('letters that cannot be seen, or that turn the text around, are written out', () => {
  assert.equal(wants({ tool: 'Bash', input: { command: 'rm a\u202e b\rls\u200b\u0007\n\tok' } }).body, 'rm a\\u202e b\\u000dls\\u200b\\u0007\n\tok');
  // A tag letter, a variation selector, a filler that looks like a space, half a letter, a private one.
  const hidden = ['\u{e0041}', '\ufe0f', '\u3164', '\u2800', '\ud800', '\ue000', '\u2028', '\u00a0', '\u3000'];
  assert.equal(wants({ tool: 'Bash', input: { command: hidden.join('.') } }).body, '\\u{e0041}.\\ufe0f.\\u3164.\\u2800.\\ud800.\\ue000.\\u2028.\\u00a0.\\u3000');
  assert.equal(wants({ tool: 'Bash', input: { command: 'echo "š日本 é ß 👍"' } }).body, 'echo "š日本 é ß 👍"');
});

test('a tool of a server is named with its server', () => {
  assert.equal(wants({ tool: 'mcp__pm__add_note', input: {} }).words, 'The agent asks: may it use add_note of pm?');
});
