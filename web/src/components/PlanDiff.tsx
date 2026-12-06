import { useMemo, useState } from 'react';
import { diffLines, diffSummary, foldDiff } from '../planDiff.ts';

interface Props {
  before: string;
  after: string;
  /** The revision numbers being compared. */
  from: number;
  to: number;
}

/** What changed in the plan's text between two revisions: removed lines, added lines, and a little around them. */
export function PlanDiff({ before, after, from, to }: Props) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const folded = useMemo(() => foldDiff(lines), [lines]);
  const [whole, setWhole] = useState(false);
  const changed = lines.some((l) => l.kind !== 'same');
  const rows = whole ? lines : folded;

  return (
    <div className="plan-diff">
      <p className="muted small">
        Revision {from} to revision {to}: {diffSummary(lines)}{' '}
        {changed && folded.length !== lines.length && (
          <button type="button" className="linkish" onClick={() => setWhole(!whole)}>
            {whole ? 'Show only what changed' : 'Show the whole plan'}
          </button>
        )}
      </p>
      {changed && (
        <div className="diff" role="group" aria-label={`Changes in the plan text from revision ${from} to revision ${to}`}>
          {rows.map((row, i) =>
            row.kind === 'skip' ? (
              <p key={i} className="diff-skip">
                {row.count} unchanged lines
              </p>
            ) : row.kind === 'add' ? (
              <ins key={i} className="diff-line diff-add">
                <span className="diff-mark">+</span>
                <span>{row.text}</span>
              </ins>
            ) : row.kind === 'del' ? (
              <del key={i} className="diff-line diff-del">
                <span className="diff-mark">−</span>
                <span>{row.text}</span>
              </del>
            ) : (
              <span key={i} className="diff-line">
                <span className="diff-mark" />
                <span>{row.text}</span>
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}
