import { useContext } from 'react';
import { api, useLoad } from '../api.ts';
import { href, lastProject } from '../App.tsx';
import { ByClaudeTag, HoldTag, KindTag, NoteMark, PriorityTag } from '../components/Status.tsx';
import { TagList } from '../components/Tags.tsx';
import { LoadError, RefreshNotice } from '../components/LoadState.tsx';
import { NotifyNote, NotifySwitch } from '../components/NotifySwitch.tsx';
import { NotifyContext } from '../useNotify.ts';
import { askOf, inboxGroups, inboxHeading } from '../inbox.ts';
import { ProjectsContext } from '../projects.ts';
import { ago, when } from '../time.ts';
import { usePageTitle } from '../title.ts';

/** The home page: every task that waits for the user, from every project, most urgent project first. */
export function InboxPage() {
  const { data: tasks, error, reload } = useLoad(() => api.needsYou(), [], 'tasks', 'needs-you');
  const projects = useContext(ProjectsContext);
  const notify = useContext(NotifyContext);
  usePageTitle('Needs you');
  if (!tasks) return error ? <LoadError error={error} retry={() => void reload()} /> : <p className="muted">Loading…</p>;

  // With nothing waiting, the way on is a project: the one used last, as before this page existed.
  const last = lastProject();
  const open = projects?.find((p) => p.name === last) ?? projects?.[0];

  return (
    <section className="list-page inbox">
      {error && <RefreshNotice error={error} />}
      <div className="list-head">
        <h1>{inboxHeading(tasks.length)}</h1>
        <NotifySwitch />
      </div>
      <NotifyNote className="notify-note inbox-note" />
      {notify?.installHint && (
        <p className="inbox-note muted">
          To get a notification on this device when a task needs you: tap Share, then Add to Home Screen. Open Plan desk
          from the Home Screen and switch on Notify me there.
        </p>
      )}
      {tasks.length === 0 && (
        <div className="empty">
          <p>Plans to read and work to test show up here, from every project.</p>
          {open && (
            <p className="muted">
              Until then: <a href={href.project(open.name)}>open {open.name}</a> to add a task or see what Claude is doing.
            </p>
          )}
        </div>
      )}
      {inboxGroups(tasks).map((g) => (
        <div key={g.project} className="group">
          <div className="group-head">
            <h2>
              <a className="inbox-project" href={href.project(g.project)}>
                {g.project}
              </a>{' '}
              <span className="muted">{g.tasks.length}</span>
            </h2>
          </div>
          <ul className="rows">
            {g.tasks.map((t) => (
              <li key={t.id}>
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
                    {t.hold && <HoldTag hold={t.hold} />}
                    {t.new_note && <NoteMark />}
                    <span title={`Waiting since ${when(t.updated_at)}`}>{ago(t.updated_at)}</span>
                  </span>
                  <span className="status tone-you">{askOf(t)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
