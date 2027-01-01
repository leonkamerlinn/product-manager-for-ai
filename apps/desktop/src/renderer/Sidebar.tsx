// Left: what waits for the owner, what is being worked on, and the projects.
import { nameOf } from '../../../../web/src/builders.ts';
import { api, useLoad, type ProjectInfo, type TaskSummary } from '../../../../web/src/api.ts';
import { href } from '../../../../web/src/nav.ts';
import type { Chat, RunnerView } from '../shared/bridge.ts';
import { stepPart } from '../shared/steps.ts';
import { drafts, runner } from './desk.ts';
import { ago, clock, Icon, Pencil, REACH } from './parts.tsx';
import { to, type Route } from './route.ts';

const asks = (t: TaskSummary) => (t.status === 'waiting_for_me' ? 'Read the plan' : t.test_step_count ? `Test ${t.test_step_count} ${t.test_step_count === 1 ? 'step' : 'steps'}` : 'Look at the result');

function ChatRow({ chat, on, files }: { chat: Chat; on: boolean; files: number }) {
  const busy = chat.state === 'working' || chat.state === 'starting';
  return (
    <a className="item" href={to.chat(chat.id)} aria-current={on}>
      <b>{chat.title}</b>
      <small className={busy ? 'busy' : ''}>
        {chat.state === 'asking' ? (
          <span className="mark">Asks you something</span>
        ) : busy ? (
          <>
            <Pencil />
            {chat.state === 'starting' ? 'Starting' : 'Working'}
          </>
        ) : chat.state === 'failed' ? (
          <span className="wrong">Failed</span>
        ) : chat.state === 'limit' ? (
          `Usage limit${chat.limited_until ? ` until ${clock(chat.limited_until)}` : ''}`
        ) : files > 0 ? (
          <span className="mark">Keep or discard</span>
        ) : null}
        <span className="cut">{chat.project}</span>
      </small>
    </a>
  );
}

function foot(view: RunnerView | null): string[] {
  if (!view) return [];
  if (view.link === 'old') return ['The runner is older than this app. Restart it in Settings.'];
  const { status } = view;
  if (!status) return ['The runner is not running. Start it in Settings.'];
  const now = Date.now();
  return [
    status.connection === 'sign_in_needed' ? 'The runner needs you to sign in' : status.connection === 'reconnecting' ? 'The runner is reconnecting' : status.paused ? 'The runner is paused' : `Runner connected, ${status.running.length} of ${status.max_active_tasks} working`,
    ...status.profiles.map((p) =>
      p.limited_until && Date.parse(p.limited_until) > now ? `${nameOf(p.name)} at its limit until ${clock(p.limited_until)}` : p.ok ? `${nameOf(p.name)} ready${p.desk ? `, ${REACH[p.desk]}` : ''}` : `${nameOf(p.name)} not usable`,
    ),
  ];
}

export function Sidebar({ route, projects, problem }: { route: Route; projects: ProjectInfo[] | null; /** Plan desk does not answer. */ problem: string | null }) {
  const view = runner.use();
  const files = drafts.use();
  const { data: waiting } = useLoad(() => api.needsYou(), [], 'tasks', 'desk-needs-you');
  const task = route.page === 'task' || route.page === 'edit' ? route.id : null;
  const running = view?.status?.running ?? [];
  const chats = [...(view?.chats ?? [])].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  const here = new Set(view?.projects);
  const absent = (name: string) => (view?.cloning.includes(name) ? 'Cloning…' : view?.missing.includes(name) ? 'Folder not found' : null);

  return (
    <aside id="left" aria-label="Tasks and chats">
      <div className="top" />
      <a className="btn new" href={to.newChat(route.page === 'project' ? route.project : undefined)}>
        <span>New chat</span>
        <span className="muted">⌘N</span>
      </a>
      {!!waiting?.length && (
        <>
          <h2>Needs you</h2>
          {waiting.map((t) => (
            <a key={t.id} className="item" href={href.task(t.id)} aria-current={t.id === task}>
              <b>{t.title}</b>
              <small>
                <span className="mark">{asks(t)}</span>
                <span className="cut">{t.project}</span>
              </small>
            </a>
          ))}
        </>
      )}
      {(chats.length > 0 || running.length > 0) && <h2>Chats and running tasks</h2>}
      {running.map((r) => (
        <a key={`t${r.task_id}`} className="item" href={href.task(r.task_id)} aria-current={r.task_id === task}>
          <b>{r.title}</b>
          <small className="busy">
            <Pencil />
            <span className="cut">
              {[stepPart(r.step), r.project, ago(r.started_at)].filter(Boolean).join(', ')}
            </span>
          </small>
        </a>
      ))}
      {chats.map((c) => (
        <ChatRow key={c.id} chat={c} on={route.page === 'chat' && route.id === c.id} files={files[c.id] ?? 0} />
      ))}
      <h2>
        Projects
        <span className="grow" />
        <a className="icon" href={to.newProject} aria-label="New project" title="New project">
          <Icon name="plus" />
        </a>
      </h2>
      {problem && <p className="wrong lost">Plan desk does not answer. {projects ? 'This is the list from before.' : 'Your chats work without it.'}</p>}
      {projects?.map((p) => (
        <a key={p.id} className="item" href={href.project(p.name)} aria-current={(route.page === 'project' || route.page === 'new-task') && route.project === p.name}>
          <b className={view?.missing.includes(p.name) ? 'muted' : undefined}>{p.name}</b>
          <small>{absent(p.name) ?? `${p.task_count} ${p.task_count === 1 ? 'task' : 'tasks'}${view && !here.has(p.name) ? ', not on this Mac' : ''}`}</small>
        </a>
      ))}
      {/* Projects this Mac has the code of and Plan desk has not heard of. */}
      {(projects || problem) &&
        [...(view?.projects ?? []), ...(view?.missing ?? [])]
          .filter((name) => !projects?.some((p) => p.name === name))
          .map((name) => (
            <a key={name} className="item" href={here.has(name) ? to.newChat(name) : href.project(name)}>
              <b className={here.has(name) ? undefined : 'muted'}>{name}</b>
              {(projects || absent(name)) && <small>{absent(name) ?? 'No tasks yet'}</small>}
            </a>
          ))}
      <a className="foot" href={to.settings}>
        {foot(view).map((l) => (
          <span key={l}>{l}</span>
        ))}
        <span className="more">Settings</span>
      </a>
    </aside>
  );
}
