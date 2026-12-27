import { useEffect, useRef, useState } from 'react';
import { api, useLoad, type TaskSummary } from '../api.ts';
import { go, href } from '../nav.ts';
import { areaOf } from '../areas.ts';
import { ByClaudeTag, HoldTag, KindTag, NoteMark, PriorityTag, RunTag, StatusBadge } from '../components/Status.tsx';
import { byPriority } from '../priority.ts';
import { TagList } from '../components/Tags.tsx';
import { BranchTag, PrLink } from '../components/Git.tsx';
import { TAG_INFO, TAGS } from '../../../server/domain/types.ts';
import { TaskBoard } from './TaskBoard.tsx';
import { closedColumn, columnCounts } from '../board.ts';
import { LoadError, RefreshNotice } from '../components/LoadState.tsx';
import { usePageTitle } from '../title.ts';
import { turn, waitsForClaude } from '../turn.ts';
import { keepNoted } from '../notes.ts';
import { ClaudePresence } from '../components/Presence.tsx';
import { QuickCapture } from '../components/QuickCapture.tsx';
import { SendAllInfo } from '../components/Explanations.tsx';
import { DEFAULT_FILTERS, hasQuery, matchesQuery, parseFilters, recentFirst, type ListFilters } from '../listFilters.ts';

type View = 'list' | 'board';

const VIEW_KEY = 'pm.view';
/** How many finished tasks the list shows before "Show all". */
const DONE_SHOWN = 5;

const filtersKey = (project: string) => `pm.filters.${project}`;

/** A project's filters and search are kept for the browser session, so Back finds the list as it was. */
function storedFilters(project: string): ListFilters {
  try {
    return parseFilters(sessionStorage.getItem(filtersKey(project)));
  } catch {
    return { ...DEFAULT_FILTERS };
  }
}

/** Which folded parts of a project's list were opened. Kept until the page is reloaded, like scroll positions. */
const unfolded = new Map<string, { done: boolean; closed: boolean }>();

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list';
  } catch {
    return 'list';
  }
}

const GROUPS: { title: string; match: (t: TaskSummary) => boolean }[] = [
  { title: 'Needs you', match: (t) => turn(t, t.checking) === 'you' },
  { title: 'With Claude', match: (t) => turn(t, t.checking) === 'claude' },
  { title: 'Drafts', match: (t) => t.status === 'draft' && !t.released },
  { title: 'Done', match: (t) => t.status === 'done' },
  { title: 'Closed', match: (t) => t.status === 'closed' },
];

export function TaskList({ project }: { project: string }) {
  const { data: tasks, error, reload } = useLoad(() => api.tasks(project), [project], 'tasks', `tasks:${project}`);
  const [filters, setFilters] = useState<ListFilters>(() => storedFilters(project));
  const [open, setOpen] = useState(() => unfolded.get(project) ?? { done: false, closed: false });
  const searchBox = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [view, setView] = useState<View>(storedView);
  const [showClosed, setShowClosed] = useState(false);
  usePageTitle(project);

  function pickView(v: View) {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // storage unavailable: the choice lasts until reload
    }
  }

  function change(patch: Partial<ListFilters>) {
    const next = { ...filters, ...patch };
    setFilters(next);
    try {
      sessionStorage.setItem(filtersKey(project), JSON.stringify(next));
    } catch {
      // storage unavailable: the filters last until the page is left
    }
  }

  function unfold(patch: Partial<typeof open>) {
    const next = { ...open, ...patch };
    setOpen(next);
    unfolded.set(project, next);
  }

  // "/" goes to the search box and "c" starts a new task, unless the key is being typed into a field.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target;
      if (el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      // The desktop app's code editor beside this page: it takes letters without being one of those.
      if (el instanceof HTMLElement && 'editContext' in el && el.editContext) return;
      if (e.key === '/' && searchBox.current) {
        e.preventDefault();
        searchBox.current.focus();
        searchBox.current.select();
      } else if (e.key === 'c') {
        e.preventDefault();
        go(href.newTask(project, 'issue'));
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [project]);

  if (!tasks) return error ? <LoadError error={error} retry={() => void reload()} /> : <p className="muted">Loading…</p>;

  const areas = new Map<string, number>();
  for (const t of tasks) {
    const a = areaOf(t.title);
    if (a) areas.set(a, (areas.get(a) ?? 0) + 1);
  }
  const areaList = [...areas].sort((a, b) => a[0].localeCompare(b[0]));
  const { kind, tag } = filters;
  const activeArea = filters.area && areas.has(filters.area) ? filters.area : null;
  // While a search is on, every match shows: no cap on Done, Closed unfolded.
  const searching = hasQuery(filters.q);
  const filtered = kind !== 'all' || tag !== null || activeArea !== null || filters.q !== '';

  const visible = tasks.filter(
    (t) =>
      (kind === 'all' || t.kind === kind) &&
      (!tag || t.tags.includes(tag)) &&
      (!activeArea || areaOf(t.title) === activeArea) &&
      matchesQuery(t, filters.q),
  );
  // Inside each group and column: high priority first, then newest. Done is ordered where it is shown.
  visible.sort(byPriority);
  const closedCount = columnCounts(visible).closed;
  // A closed task with a note you haven't seen brings the Closed column with it.
  const closedCol = closedColumn(showClosed, searching, closedCount, visible.some((t) => t.status === 'closed' && t.new_note));
  const closedShown = closedCol.shown;
  // Every task Claude has something to do on, whatever the filters show.
  const withClaude = tasks.filter(waitsForClaude).length;

  async function sendAll(rows: TaskSummary[]) {
    const n = rows.length;
    if (!window.confirm(`Send ${n} draft${n === 1 ? '' : 's'} to Claude? Claude plans them in order.`)) return;
    setSending(true);
    setSendError(null);
    try {
      await api.releaseMany(rows.map((t) => t.id));
    } catch (e) {
      setSendError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="list-page">
      {error && <RefreshNotice error={error} />}
      <div className="list-head">
        <h1>{project}</h1>
        <div className="view-switch" role="group" aria-label="View">
          {(['list', 'board'] as const).map((v) => (
            <button key={v} type="button" className={view === v ? 'chip on' : 'chip'} aria-pressed={view === v} onClick={() => pickView(v)}>
              {v === 'list' ? 'List' : 'Board'}
            </button>
          ))}
        </div>
        <div className="actions">
          <a className="button primary" href={href.newTask(project, 'issue')} title="New task (press c)" aria-keyshortcuts="c">
            New task
          </a>
        </div>
      </div>

      <QuickCapture project={project} filterKind={kind} onAdded={() => void reload()} />

      <div className="filters" role="group" aria-label="Show">
        <input
          ref={searchBox}
          type="search"
          className="task-search"
          placeholder="Search title or #12"
          aria-label="Search tasks"
          aria-keyshortcuts="/"
          title="Search (press /)"
          value={filters.q}
          onChange={(e) => change({ q: e.target.value })}
        />
        {(['all', 'issue', 'feature'] as const).map((f) => (
          <button key={f} type="button" className={kind === f ? 'chip on' : 'chip'} aria-pressed={kind === f} onClick={() => change({ kind: f })}>
            {f === 'all' ? 'All' : f === 'issue' ? 'Issues' : 'Features'}
          </button>
        ))}
        {view === 'board' && (
          <button type="button" className={showClosed ? 'chip on' : 'chip'} aria-pressed={showClosed} onClick={() => setShowClosed(!showClosed)}>
            {closedCount ? `Show closed (${closedCount})` : 'Show closed'}
          </button>
        )}
        {areaList.length >= 2 && (
          <select className="area-select" aria-label="Area" value={activeArea ?? ''} onChange={(e) => change({ area: e.target.value || null })}>
            <option value="">All areas</option>
            {areaList.map(([a, n]) => (
              <option key={a} value={a}>
                {a} ({n})
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="filters tag-filters" role="group" aria-label="Tag">
        <button type="button" className={tag === null ? 'chip on' : 'chip'} aria-pressed={tag === null} onClick={() => change({ tag: null })}>
          Any tag
        </button>
        {TAGS.map((t) => (
          <button
            key={t}
            type="button"
            className={tag === t ? 'chip on' : 'chip'}
            aria-pressed={tag === t}
            title={TAG_INFO[t].meaning}
            onClick={() => change({ tag: tag === t ? null : t })}
          >
            {TAG_INFO[t].label}
          </button>
        ))}
      </div>

      {tasks.length === 0 && (
        <div className="empty">
          <p>No tasks in {project} yet.</p>
          <p className="muted">
            Write an issue for a small fix or a feature for bigger work. Claude plans it and waits for your answers. A title in the box above is
            enough to start.
          </p>
        </div>
      )}
      {tasks.length > 0 && visible.length === 0 && (
        <p className="muted filters-empty">
          No tasks match.{' '}
          <button type="button" className="linkish" onClick={() => change(DEFAULT_FILTERS)}>
            Clear the search and filters
          </button>
        </p>
      )}
      {visible.length > 0 && filtered && (
        <p className="muted small filters-on">
          Showing {visible.length} of {tasks.length} tasks.{' '}
          <button type="button" className="linkish" onClick={() => change(DEFAULT_FILTERS)}>
            Show all
          </button>
        </p>
      )}
      {sendError && <p className="error">{sendError}</p>}

      {view === 'board' && !closedShown && closedCount > 0 && closedCount === visible.length && (
        <p className="muted filters-empty">Only closed tasks match. Press Show closed to see them.</p>
      )}
      {view === 'board' && tasks.length > 0 && (
        <div className="board-presence">
          <ClaudePresence project={project} waiting={withClaude} />
        </div>
      )}
      {view === 'board' && visible.length > 0 && (
        <TaskBoard
          tasks={visible}
          showClosed={closedShown}
          closedNotedOnly={closedCol.notedOnly}
          revealClosed={closedCol.reveal}
          allDone={open.done || searching}
          onAllDone={searching ? undefined : (all) => unfold({ done: all })}
          sending={sending}
          onSendAll={sendAll}
        />
      )}

      {view === 'list' && GROUPS.map((g) => {
        const all = visible.filter(g.match);
        if (!all.length) return null;
        const done = g.title === 'Done';
        const closed = g.title === 'Closed';
        // Finished work: the latest first, and only the latest few until asked for more.
        if (done) all.sort(recentFirst);
        const capped = done && !searching && all.length > DONE_SHOWN;
        // A task with a note you haven't seen shows even where its group is folded or cut short.
        const rows = closed && !searching && !open.closed ? keepNoted(all, 0) : capped && !open.done ? keepNoted(all, DONE_SHOWN) : all;
        return (
          <div key={g.title} className={`group ${g.title === 'Needs you' ? 'group-you' : ''}`}>
            <div className={closed ? 'group-head group-head-fold' : 'group-head'}>
              <h2>
                {g.title} <span className="muted">{all.length}</span>
              </h2>
              {g.title === 'Drafts' && (
                <span className="with-info">
                  <button type="button" className="button small" disabled={sending} onClick={() => sendAll(all)}>
                    {all.length === 1 ? 'Send it to Claude' : `Send all ${all.length} to Claude`}
                  </button>
                  <SendAllInfo />
                </span>
              )}
              {g.title === 'With Claude' && <ClaudePresence project={project} waiting={withClaude} />}
              {closed && !searching && (
                <button type="button" className="linkish small" aria-expanded={open.closed} onClick={() => unfold({ closed: !open.closed })}>
                  {open.closed ? 'Hide' : 'Show'}
                </button>
              )}
            </div>
            {rows.length > 0 && (
            <ul className="rows">
              {rows.map((t) => (
                <li key={t.id}>
                  {/* The title link covers the row (::after), so the PR link can sit inside without nesting links. */}
                  <div className="row">
                    <KindTag kind={t.kind} />
                    <span className="row-main">
                      <span className="row-id">#{t.id}</span>
                      <a className="row-title row-link" href={href.task(t.id)}>
                        {t.title}
                      </a>
                    </span>
                    <span className="row-meta">
                      <PriorityTag priority={t.priority} />
                      <TagList tags={t.tags} />
                      {t.by_claude ? <ByClaudeTag /> : null}
                      <RunTag runtime={t.runtime} />
                      {t.hold && <HoldTag hold={t.hold} />}
                      {t.new_note && <NoteMark />}
                      {t.branch && <BranchTag branch={t.branch} />}
                      {t.pr_url && <PrLink url={t.pr_url} />}
                      {t.attachment_count > 0 && <span title="Images">{t.attachment_count} img</span>}
                      {t.revision_count > 0 && <span title="Plan revisions">rev {t.revision_count}</span>}
                      {t.unread_by_claude > 0 && t.status !== 'closed' && <span className="unread">Claude hasn't read your reply</span>}
                    </span>
                    <StatusBadge status={t.status} released={!!t.released} testing={t.test_step_count > 0} checking={t.checking} part={t.part} />
                  </div>
                </li>
              ))}
            </ul>
            )}
            {capped && (
              <button type="button" className="linkish small group-more" aria-expanded={open.done} onClick={() => unfold({ done: !open.done })}>
                {open.done ? `Show only the latest ${DONE_SHOWN}` : `Show all ${all.length}`}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
