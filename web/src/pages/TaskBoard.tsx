import { useEffect, useRef } from 'react';
import type { TaskSummary } from '../api.ts';
import { href } from '../nav.ts';
import { BOARD_COLUMNS, boardColumn } from '../board.ts';
import { keepNoted } from '../notes.ts';
import { recentFirst } from '../listFilters.ts';
import { ByClaudeTag, HoldTag, KindTag, NoteMark, PriorityTag, RunTag, StatusBadge } from '../components/Status.tsx';
import { TagList } from '../components/Tags.tsx';
import { PrLink } from '../components/Git.tsx';
import { SendAllInfo } from '../components/Explanations.tsx';

interface Props {
  /** The tasks after the page's filters, high priority first, then newest. */
  tasks: TaskSummary[];
  showClosed: boolean;
  /** Closed shows only for a note the user hasn't seen: it holds just the tasks with one. */
  closedNotedOnly?: boolean;
  /** The user switched Closed on (not a search that shows it): the board slides to it. */
  revealClosed: boolean;
  /** Done shows every task, not only the latest few. */
  allDone: boolean;
  /** Switches between the latest few and all. Left out while a search shows every match. */
  onAllDone?: (all: boolean) => void;
  sending: boolean;
  onSendAll: (drafts: TaskSummary[]) => void;
}

/** How many finished tasks the Done column shows before "Show all". */
const DONE_SHOWN = 10;

/** The project's tasks as stage columns, left to right in the order a task moves. */
export function TaskBoard({ tasks, showClosed, closedNotedOnly, revealClosed, allDone, onAllDone, sending, onSendAll }: Props) {
  const columns = BOARD_COLUMNS.filter((c) => c.key !== 'closed' || showClosed);
  const boardRef = useRef<HTMLDivElement>(null);
  const revealed = useRef(revealClosed);
  // Closed is the last column, often past the right edge: bring it into view when the user switches
  // it on. A search that shows it leaves the board where it is.
  useEffect(() => {
    if (revealClosed && !revealed.current) {
      const b = boardRef.current;
      b?.scrollTo({ left: b.scrollWidth, behavior: 'smooth' });
    }
    revealed.current = revealClosed;
  }, [revealClosed]);
  return (
    <div ref={boardRef} className="board" role="region" aria-label="Task board" tabIndex={0}>
      {columns.map((c) => {
        const all = tasks.filter((t) => boardColumn(t) === c.key);
        // Finished work: the latest first, and only the latest few until asked for more.
        if (c.key === 'done') all.sort(recentFirst);
        const capped = c.key === 'done' && all.length > DONE_SHOWN;
        // A task with a note you haven't seen shows even where its column is cut short or not asked for.
        const rows = c.key === 'closed' && closedNotedOnly ? keepNoted(all, 0) : capped && !allDone ? keepNoted(all, DONE_SHOWN) : all;
        return (
          <section key={c.key} className={`board-col${c.you ? ' board-col-you' : ''}`} aria-label={c.title}>
            <div className="board-col-head">
              <h2>
                {c.title} <span className="muted">{all.length}</span>
              </h2>
              {/* A column is too narrow for the button and the icon side by side: the icon ends the title's line. */}
              {c.key === 'draft' && rows.length > 0 && <SendAllInfo above />}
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
            {capped && onAllDone && (
              <button type="button" className="linkish small group-more" aria-expanded={allDone} onClick={() => onAllDone(!allDone)}>
                {allDone ? `Show only the latest ${DONE_SHOWN}` : `Show all ${all.length}`}
              </button>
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
        <RunTag runtime={t.runtime} />
        <StatusBadge status={t.status} released={!!t.released} testing={t.test_step_count > 0} checking={t.checking} part={t.part} />
      </div>
      <a className="card-title row-link" href={href.task(t.id)}>
        {t.title}
      </a>
      {(t.tags.length > 0 || !!t.by_claude || !!t.hold || t.new_note || !!t.pr_url || unread) && (
        <div className="card-meta">
          <TagList tags={t.tags} />
          {t.by_claude ? <ByClaudeTag /> : null}
          {t.hold && <HoldTag hold={t.hold} />}
          {t.new_note && <NoteMark />}
          {t.pr_url && <PrLink url={t.pr_url} />}
          {unread && <span className="unread">Claude hasn't read your reply</span>}
        </div>
      )}
    </div>
  );
}
