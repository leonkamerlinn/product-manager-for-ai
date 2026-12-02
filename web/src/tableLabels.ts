// Each table cell gets its column name as data-label. On a phone, styles.css shows a table
// as one column (a card per row) and prints that name above each value.

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

function text(node: HNode): string {
  return node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(text).join('');
}

function kids(node: HNode | undefined, tag: string): HNode[] {
  return (node?.children ?? []).filter((c) => c.type === 'element' && c.tagName === tag);
}

function label(table: HNode): void {
  const names = kids(kids(kids(table, 'thead')[0], 'tr')[0], 'th').map((th) => text(th).trim());
  for (const body of kids(table, 'tbody')) {
    for (const row of kids(body, 'tr')) {
      kids(row, 'td').forEach((td, i) => {
        if (names[i]) td.properties = { ...td.properties, dataLabel: names[i] };
      });
    }
  }
}

function walk(node: HNode): void {
  if (node.type === 'element' && node.tagName === 'table') label(node);
  node.children?.forEach(walk);
}

/** Rehype plugin. */
export function rehypeTableLabels() {
  return (tree: HNode) => walk(tree);
}
