import { useEffect, useRef } from 'react';
import type { TaskSummary } from '../api.ts';
import { href } from '../App.tsx';
import { BOARD_COLUMNS, boardColumn } from '../board.ts';
import { ByClaudeTag, KindTag, PriorityTag, StatusBadge } from '../components/Status.tsx';
import { TagList } from '../components/Tags.tsx';
import { PrLink } from '../components/Git.tsx';

interface Props {
  /** The tasks after the page's filters, high priority first, then newest. */
  tasks: TaskSummary[];
  showClosed: boolean;
  sending: boolean;
  onSendAll: (drafts: TaskSummary[]) => void;
}

/** The project's tasks as stage columns, left to right in the order a task moves. */
export function TaskBoard({ tasks, showClosed, sending, onSendAll }: Props) {
  const columns = BOARD_COLUMNS.filter((c) => c.key !== 'closed' || showClosed);
  const boardRef = useRef<HTMLDivElement>(null);
  const shownClosed = useRef(showClosed);
  // Closed is the last column, often past the right edge: bring it into view when it is switched on.
  useEffect(() => {
    if (showClosed && !shownClosed.current) {
      const b = boardRef.current;
      b?.scrollTo({ left: b.scrollWidth, behavior: 'smooth' });
    }
    shownClosed.current = showClosed;
  }, [showClosed]);
  return (
    <div ref={boardRef} className="board" role="region" aria-label="Task board" tabIndex={0}>
      {columns.map((c) => {
        const rows = tasks.filter((t) => boardColumn(t) === c.key);
        return (
          <section key={c.key} className={`board-col${c.you ? ' board-col-you' : ''}`} aria-label={c.title}>
            <div className="board-col-head">
              <h2>
                {c.title} <span className="muted">{rows.length}</span>
              </h2>
              {c.key === 'draft' && rows.length > 0 && (
                <button type="button" className="button small" disabled={sending} onClick={() => onSendAll(rows)}>
                  {rows.length === 1 ? 'Send it to Claude' : `Send all ${rows.length} to Claude`}
                </button>
              )}
            </div>
            {rows.length ? (
              <ul className="cards">
                {rows.map((t) => (
                  <li key={t.id}>
                    <Card t={t} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small board-empty">Nothing here</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Card({ t }: { t: TaskSummary }) {
  const unread = t.unread_by_claude > 0 && t.status !== 'closed';
  return (
    // The title link covers the card (::after), so the PR link can sit inside without nesting links.
    <div className="card">
      <div className="card-top">
        <KindTag kind={t.kind} />
        <span className="muted small">#{t.id}</span>
        <PriorityTag priority={t.priority} />
        <StatusBadge status={t.status} released={!!t.released} testing={t.test_step_count > 0} checking={t.checking} />
      </div>
      <a className="card-title row-link" href={href.task(t.id)}>
        {t.title}
      </a>
      {(t.tags.length > 0 || !!t.by_claude || !!t.pr_url || unread) && (
        <div className="card-meta">
          <TagList tags={t.tags} />
          {t.by_claude ? <ByClaudeTag /> : null}
          {t.pr_url && <PrLink url={t.pr_url} />}
          {unread && <span className="unread">Claude hasn't read your reply</span>}
        </div>
      )}
    </div>
  );
}
