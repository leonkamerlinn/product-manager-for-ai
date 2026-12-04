import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { remarkTaskLinks } from '../web/src/taskLinks.ts';

const html = (md: string) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkTaskLinks] }, md));

test('"#8" in Claude\'s text links to task 8, in sentences, lists, bold and tables', () => {
  assert.match(html('Please accept #8.'), /Please accept <a href="#\/t\/8" title="Open task #8">#8<\/a>\./);
  assert.match(html('- **#8 has its own plan, still waiting.**'), /<strong><a href="#\/t\/8"[^>]*>#8<\/a> has its own plan/);
  assert.match(html('| Task | State |\n|---|---|\n| #12 | waiting |'), /<td><a href="#\/t\/12"/);
  const both = html('Accept #8, then #21 (#22 is done).');
  assert.match(both, /href="#\/t\/8"/);
  assert.match(both, /href="#\/t\/21"/);
  assert.match(both, /\(<a href="#\/t\/22"/);
});

test('code, existing links, GitHub pull requests and look-alikes stay as they are', () => {
  for (const md of [
    '`#8`',
    '```\nsee #8\n```',
    'Merged PR #13.',
    'Opened pull request #14.',
    '[see #8](https://example.com/x)',
    'https://pm.example.com/#/t/22',
    'a#8',
    '&#8',
    '#0',
    '#8a',
    '#1234567',
    'Section #10',
    'color #333',
    'PRs #24 and #25',
    'PRs #24, #25, and #26',
  ]) {
    assert.doesNotMatch(html(md), /href="#\/t\//, md);
  }
});

test('real mentions near words like step and colour still link', () => {
  for (const md of ['Next step: #19', 'Fix the colors #19 reported', '## Steps\n\n#19 must land first']) {
    assert.match(html(md), /href="#\/t\/19"/, md);
  }
});

test('a long list of pull requests links none of its numbers', () => {
  const list = Array.from({ length: 16 }, (_, i) => `#${101 + i}`).join(', ');
  assert.doesNotMatch(html(`Merged PRs ${list}.`), /href="#\/t\//);
  assert.match(html('the section #19 added'), /href="#\/t\/19"/);
});
