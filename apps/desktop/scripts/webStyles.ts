// The web app's stylesheet, for the web pages this app shows in its middle column. It is written
// for a whole browser window: here it holds inside `.web` only, and what it does for a narrow
// window it does for a narrow column.
import type { Plugin } from 'vite';

/** The blocks of one at-rule, whole, with the place each has. */
function blocks(css: string, start: RegExp): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  for (const m of css.matchAll(start)) {
    let depth = 0;
    let i = m.index;
    do {
      i = css.slice(i + 1).search(/[{}]/) + i + 1;
      depth += css[i] === '{' ? 1 : -1;
    } while (depth > 0);
    found.push({ from: m.index, to: i + 1 });
  }
  return found;
}

export function scoped(css: string): string {
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // Keyframes have no scope.
  let frames = '';
  for (const { from, to } of blocks(rest, /@keyframes\b/g).reverse()) {
    frames = `${rest.slice(from, to)}\n${frames}`;
    rest = rest.slice(0, from) + rest.slice(to);
  }
  rest = rest
    .replace(/\bhtml,\s*body\b/g, ':scope')
    .replace(/(^|[\s,}])(?::root|html|body)(?=[\s,{:.[])/gm, '$1:scope')
    .replace(/@media \((max-width: \d+px)\)(?:, \(pointer: coarse\))?/g, '@container web ($1)');
  return `${frames}@scope (.web) {\n${rest}\n}\n`;
}

export function webStyles(): Plugin {
  return {
    name: 'plandesk-web-styles',
    enforce: 'pre',
    transform(code, id) {
      return id.split('?')[0].endsWith('/web/src/styles.css') ? { code: scoped(code), map: null } : null;
    },
  };
}
