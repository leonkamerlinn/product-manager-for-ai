// Where a link leads. Plans and the agent's words name files as links, and a page that followed one
// would be loaded anew, with everything typed in it gone.

/** `undefined`: it is an address of the window's own or of Plan desk's, and is followed as it is. */
export type Leads = { web: string } | { file: string; line?: number } | null | undefined;

/** `root`: the folder the words were written in, when that is known. */
export function leadsTo(href: string, root: string | null): Leads {
  if (href.startsWith('#/') || href.startsWith('/api/')) return undefined;
  if (/^https?:\/\//i.test(href)) return { web: href };
  let path: string;
  try {
    path = decodeURIComponent(href);
  } catch {
    return null;
  }
  // src/a.ts#L12, src/a.ts#L3-L9, src/a.ts:7:3
  const at = /^([^#?]*?)(?::(\d+)(?::\d+)?)?(?:[#?](?:L(\d+))?.*)?$/s.exec(path);
  if (!at) return null;
  path = at[1];
  if (root && path.startsWith(`${root}/`)) path = path.slice(root.length + 1);
  path = path.replace(/^(?:\.\/)+/, '');
  // Nowhere, another kind of address, or a folder that is not this one.
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || /^[/~]/.test(path)) return null;
  const line = Number(at[2] ?? at[3]);
  return line ? { file: path, line } : { file: path };
}
