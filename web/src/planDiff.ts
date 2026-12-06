// What changed between two revisions of a plan, line by line. The plan is Markdown, and it is
// compared as the text Claude wrote, not as the page it renders to.

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
/** A line, or a run of unchanged lines folded away. */
export type DiffRow = DiffLine | { kind: 'skip'; count: number };

/** Above this many cell comparisons the plans are not compared line by line: the page must not hang. */
const MAX_CELLS = 2_000_000;

/** The lines that count: no line-ending style, no spaces at a line's end, no empty lines at the end. */
function linesOf(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Every line of both plans in reading order: unchanged, removed from `before`, or added in `after`. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  // Most of a revised plan is the same at both ends; only the middle needs the full comparison.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }));
  const n = endA - start;
  const m = endB - start;
  if (n * m > MAX_CELLS) {
    for (let i = start; i < endA; i++) out.push({ kind: 'del', text: a[i] });
    for (let j = start; j < endB; j++) out.push({ kind: 'add', text: b[j] });
  } else {
    // lcs[i * w + j]: the longest common run of lines of a[start + i..] and b[start + j..].
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[start + i] === b[start + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        out.push({ kind: 'same', text: b[start + j] });
        i++;
        j++;
      } else if (i < n && (j === m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        // On a tie the old line comes first, so a changed line reads "was, now".
        out.push({ kind: 'del', text: a[start + i++] });
      } else {
        out.push({ kind: 'add', text: b[start + j++] });
      }
    }
  }
  for (let i = endB; i < b.length; i++) out.push({ kind: 'same', text: b[i] });
  return out;
}

/**
 * The diff with long unchanged stretches folded: `context` lines stay around each change. A stretch
 * is folded only when that hides at least two lines; one line would take the same room as its note.
 */
export function foldDiff(lines: DiffLine[], context = 2): DiffRow[] {
  const rows: DiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== 'same') {
      rows.push(lines[i++]);
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end].kind === 'same') end++;
    const keepStart = i === 0 ? 0 : context;
    const keepEnd = end === lines.length ? 0 : context;
    const hidden = end - i - keepStart - keepEnd;
    if (hidden >= 2) {
      rows.push(...lines.slice(i, i + keepStart), { kind: 'skip', count: hidden }, ...lines.slice(end - keepEnd, end));
    } else {
      rows.push(...lines.slice(i, end));
    }
    i = end;
  }
  return rows;
}

/** One sentence on how much changed. */
export function diffSummary(lines: DiffLine[]): string {
  const added = lines.filter((l) => l.kind === 'add').length;
  const removed = lines.filter((l) => l.kind === 'del').length;
  const count = (n: number) => `${n} line${n === 1 ? '' : 's'}`;
  if (!added && !removed) return 'The plan text is the same.';
  if (!removed) return `${count(added)} added.`;
  if (!added) return `${count(removed)} removed.`;
  return `${count(added)} added, ${removed} removed.`;
}
