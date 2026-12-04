// "#8" in text shown as Markdown links to task 8. Code, existing links, GitHub pull requests
// ("PR #13") and other look-alikes stay as they are. The mention rule itself is shared with the server.
import { taskMentions } from '../../server/domain/refs.ts';

type MdNode = { type: string; value?: string; url?: string; title?: string | null; children?: MdNode[] };

function split(text: string): MdNode[] {
  const out: MdNode[] = [];
  let from = 0;
  for (const m of taskMentions(text)) {
    if (m.index > from) out.push({ type: 'text', value: text.slice(from, m.index) });
    out.push({ type: 'link', url: `#/t/${m.n}`, title: `Open task #${m.n}`, children: [{ type: 'text', value: `#${m.n}` }] });
    from = m.index + m.length;
  }
  if (from === 0) return [{ type: 'text', value: text }];
  if (from < text.length) out.push({ type: 'text', value: text.slice(from) });
  return out;
}

function walk(node: MdNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text') return split(child.value ?? '');
    walk(child);
    return [child];
  });
}

/** Remark plugin. Code is never a text node, so it is skipped without a check. */
export function remarkTaskLinks() {
  return (tree: MdNode) => walk(tree);
}
