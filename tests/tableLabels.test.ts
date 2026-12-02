import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { rehypeTableLabels } from '../web/src/tableLabels.ts';

const html = (md: string) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeTableLabels] }, md));

test('each table cell carries its column name, so a phone can show it above the value', () => {
  const out = html(
    [
      '| **Phone** | Last use of the `run.app` address | On it yet? |',
      '|---|---|---|',
      '| Galaxy A15 | today **07:31Z** | not seen yet |',
      '| Android 10 | today 05:17Z | probably |',
    ].join('\n'),
  );
  assert.match(out, /<td data-label="Phone">Galaxy A15<\/td>/);
  assert.match(out, /<td data-label="Last use of the run.app address">today <strong>07:31Z<\/strong><\/td>/);
  assert.match(out, /<td data-label="On it yet\?">probably<\/td>/);
  assert.equal(out.match(/data-label=/g)?.length, 6);
});

test('a column with an empty name gets no label, and text outside tables is unchanged', () => {
  const out = html('Intro text.\n\n|  | Value |\n|---|---|\n| a | b |');
  assert.match(out, /<td>a<\/td>/);
  assert.match(out, /<td data-label="Value">b<\/td>/);
  assert.match(out, /<p>Intro text\.<\/p>/);
});
