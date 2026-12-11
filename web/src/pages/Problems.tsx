import { useEffect, useState } from 'react';
import { api, useLoad, type Problem, type ProblemFilter, type ProblemSummary, type ProjectSummary } from '../api.ts';
import { go, href, lastProject } from '../App.tsx';
import { ago, when } from '../time.ts';
import { LoadError, RefreshNotice } from '../components/LoadState.tsx';
import { usePageTitle } from '../title.ts';

const FILTERS: { key: ProblemFilter; label: string; empty: string }[] = [
  { key: 'open', label: 'Open', empty: 'Nothing has gone wrong.' },
  { key: 'errors', label: 'Errors', empty: 'No open errors.' },
  { key: 'warnings', label: 'Warnings', empty: 'No open warnings.' },
  { key: 'resolved', label: 'Resolved', empty: 'Nothing resolved yet.' },
];

const SOURCE: Record<Problem['source'], string> = {
  server: 'Server',
  claude: 'Claude',
  helper: 'Helper',
  'sign-in': 'Sign-in',
  browser: 'Browser',
  runner: 'Runner',
};

export function ProblemsPage() {
  const [filter, setFilter] = useState<ProblemFilter>('open');
  const { data: rows, error, reload } = useLoad(() => api.problems(filter), [filter], 'problems', `problems:${filter}`);
  const { data: summary, reload: reloadSummary } = useLoad(() => api.problemSummary(), [], 'problems');
  const { data: projects } = useLoad(() => api.projects(), []);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  usePageTitle('Problems');

  // Claude's last call changes without a live update; keep the line fresh while the page is open.
  useEffect(() => {
    const t = setInterval(() => void reloadSummary(), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = FILTERS.find((f) => f.key === filter)!;

  async function resolveAll() {
    if (!rows?.length) return;
    const n = rows.length;
    if (!window.confirm(`Resolve ${n} problem${n === 1 ? '' : 's'}? Any that happen again come back.`)) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.resolveAllProblems(filter);
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="problems-page">
      <div className="list-head">
        <h1>Problems</h1>
      </div>
      <p className="muted">
        Errors and warnings from the server, Claude's tools, the helper, sign-in and this web app. Repeats are grouped. Resolving one
        hides it until it happens again.
      </p>
      {summary && <ClaudeLine summary={summary} />}

      <div className="filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" className={filter === f.key ? 'chip on' : 'chip'} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
            {f.key === 'errors' && summary && summary.open_errors > 0 ? ` ${summary.open_errors}` : ''}
            {f.key === 'warnings' && summary && summary.open_warnings > 0 ? ` ${summary.open_warnings}` : ''}
          </button>
        ))}
        {filter !== 'resolved' && rows && rows.length > 1 && (
          <button type="button" className="button small problems-resolve-all" disabled={busy} onClick={resolveAll}>
            Resolve all {rows.length}
          </button>
        )}
      </div>

      {error && (rows ? <RefreshNotice error={error} /> : <LoadError error={error} retry={() => void reload()} />)}
      {actionError && <p className="error">{actionError}</p>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && rows.length === 0 && (
        <div className="empty">
          <p>{current.empty}</p>
        </div>
      )}
      {rows && rows.length > 0 && (
        <ul className="problems">
          {rows.map((p) => (
            <ProblemRow key={p.id} p={p} projects={projects ?? []} onChange={() => void reload()} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ClaudeLine({ summary }: { summary: ProblemSummary }) {
  const call = summary.claude_last_call;
  const refused = summary.claude_last_refused;
  const refusedIsNewer = refused && (!call || refused.at > call.at);
  return (
    <div className="claude-line">
      <p>
        {call ? (
          <>
            Claude's last call reached the server <strong>{ago(call.at)}</strong>{' '}
            <span className="muted">
              ({call.what}
              {call.project ? `, ${call.project}` : ''})
            </span>
            .
          </>
        ) : (
          'No call from Claude has been recorded yet.'
        )}
        {refusedIsNewer && (
          <>
            {' '}
            <span className="error">
              Its last attempt, {ago(refused.at)}, was refused because the sign-in had expired. Run <code>/mcp</code> in that session and
              reconnect.
            </span>
          </>
        )}
      </p>
      <p className="muted small">
        If Claude reports an error (like a 503) and this time didn't change, the call never reached this server: the problem is between Claude
        and the app. Server running since {when(summary.server_started_at)}.
      </p>
    </div>
  );
}

function ProblemRow({ p, projects, onChange }: { p: Problem; projects: ProjectSummary[]; onChange: () => void }) {
  const [project, setProject] = useState<string>(() => {
    const last = lastProject();
    return projects.some((x) => x.name === last) ? last! : (projects[0]?.name ?? '');
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = project && projects.some((x) => x.name === project) ? project : (projects[0]?.name ?? '');

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function makeTask() {
    setBusy(true);
    setError(null);
    try {
      const { task_id } = await api.problemTask(p.id, chosen);
      go(href.task(task_id));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <li className={`problem problem-${p.level}`}>
      <details>
        <summary>
          <span className={`status ${p.level === 'error' ? 'tone-danger' : 'tone-you'}`}>{p.level === 'error' ? 'Error' : 'Warning'}</span>
          <span className="problem-title">{p.title}</span>
          <span className="problem-meta">
            <span>
              {SOURCE[p.source]}
              {p.where ? ` · ${p.where}` : ''}
            </span>
            {p.count > 1 && <span title={`${p.count} times`}>×{p.count}</span>}
            <span title={when(p.last_at)}>{ago(p.last_at)}</span>
            {p.came_back && !p.resolved_at && <span className="status tone-danger">Came back</span>}
            {p.task_id && (
              <a href={href.task(p.task_id)} onClick={(e) => e.stopPropagation()}>
                Task #{p.task_id}
              </a>
            )}
          </span>
        </summary>
        <div className="problem-body">
          <p className="muted small">
            First seen {when(p.first_at)}, last seen {when(p.last_at)}
            {p.count > 1 ? `, ${p.count} times` : ''}.{p.resolved_at ? ` Resolved ${when(p.resolved_at)}.` : ''}
          </p>
          {p.detail && <pre className="problem-detail">{p.detail}</pre>}
          <div className="row-actions problem-actions">
            {p.resolved_at ? (
              <button type="button" className="button small" disabled={busy} onClick={() => act(() => api.reopenProblem(p.id))}>
                Reopen
              </button>
            ) : (
              <button type="button" className="button small" disabled={busy} onClick={() => act(() => api.resolveProblem(p.id))}>
                Resolve
              </button>
            )}
            {projects.length > 0 && (
              <span className="make-task">
                <select className="area-select" aria-label="Project for the task" value={chosen} onChange={(e) => setProject(e.target.value)}>
                  {projects.map((x) => (
                    <option key={x.id} value={x.name}>
                      {x.name}
                    </option>
                  ))}
                </select>
                <button type="button" className="button small" disabled={busy || !chosen} onClick={makeTask}>
                  {p.task_id ? 'Make another task' : 'Make it a task'}
                </button>
              </span>
            )}
          </div>
          <p className="muted small">"Make it a task" files a private draft issue, tagged Bug, for you to edit and send to Claude.</p>
          {error && <p className="error">{error}</p>}
        </div>
      </details>
    </li>
  );
}
