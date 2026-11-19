import { useState } from 'react';
import { api, useLoad, type TaskSummary } from '../api.ts';
import { href } from '../App.tsx';
import { KindTag, StatusBadge } from '../components/Status.tsx';

type Filter = 'all' | 'issue' | 'feature';

const GROUPS: { title: string; empty?: string; match: (t: TaskSummary) => boolean }[] = [
  { title: 'Needs you', match: (t) => t.status === 'waiting_for_me' || t.status === 'needs_review' },
  {
    title: 'With Claude',
    match: (t) => ['planning', 'plan_accepted', 'in_progress'].includes(t.status) || (t.status === 'draft' && !!t.released),
  },
  { title: 'Drafts', match: (t) => t.status === 'draft' && !t.released },
  { title: 'Done', match: (t) => t.status === 'done' },
];

export function TaskList({ project }: { project: string }) {
  const { data: tasks, error } = useLoad(() => api.tasks(project), [project]);
  const [filter, setFilter] = useState<Filter>('all');

  if (error) return <p className="error">{error}</p>;
  if (!tasks) return <p className="muted">Loading…</p>;

  const visible = tasks.filter((t) => filter === 'all' || t.kind === filter);

  return (
    <section className="list-page">
      <div className="list-head">
        <h1>{project}</h1>
        <div className="actions">
          <a className="button" href={href.newTask(project, 'issue')}>
            New issue
          </a>
          <a className="button" href={href.newTask(project, 'feature')}>
            New feature
          </a>
        </div>
      </div>

      <div className="filters" role="group" aria-label="Show">
        {(['all', 'issue', 'feature'] as const).map((f) => (
          <button key={f} type="button" className={filter === f ? 'chip on' : 'chip'} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'issue' ? 'Issues' : 'Features'}
          </button>
        ))}
      </div>

      {tasks.length === 0 && (
        <div className="empty">
          <p>No tasks in {project} yet.</p>
          <p className="muted">Write an issue for a small fix or a feature for bigger work. Claude plans it and waits for your answers.</p>
        </div>
      )}

      {GROUPS.map((g) => {
        const rows = visible.filter(g.match);
        if (!rows.length) return null;
        return (
          <div key={g.title} className={`group ${g.title === 'Needs you' ? 'group-you' : ''}`}>
            <h2>
              {g.title} <span className="muted">{rows.length}</span>
            </h2>
            <ul className="rows">
              {rows.map((t) => (
                <li key={t.id}>
                  <a className="row" href={href.task(t.id)}>
                    <KindTag kind={t.kind} />
                    <span className="row-title">{t.title}</span>
                    <span className="row-meta">
                      {t.attachment_count > 0 && <span title="Images">{t.attachment_count} img</span>}
                      {t.revision_count > 0 && <span title="Plan revisions">rev {t.revision_count}</span>}
                      {t.unread_by_claude > 0 && <span className="unread">Claude hasn't read your reply</span>}
                    </span>
                    <StatusBadge status={t.status} released={!!t.released} />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
