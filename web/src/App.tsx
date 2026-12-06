import { useEffect, useRef, useState } from 'react';
import { api, useConnected, useLoad, type AppConfig } from './api.ts';
import { TaskList } from './pages/TaskList.tsx';
import { TaskForm } from './pages/TaskForm.tsx';
import { TaskDetailPage } from './pages/TaskDetail.tsx';
import { ProblemsPage } from './pages/Problems.tsx';
import { InboxPage } from './pages/Inbox.tsx';
import type { Kind } from '../../server/domain/types.ts';
import { useScrollRestoration } from './scroll.ts';
import { setNeedsYouCount } from './title.ts';
import { ProjectsContext } from './projects.ts';
import { allowNotifications, needsYouText, notifySupported, notifyWanted, setFavicon, shouldNotify, showNotification, storeNotify } from './notify.ts';

export type Route =
  | { page: 'home' }
  | { page: 'project'; project: string }
  | { page: 'new'; project: string; kind: Kind }
  | { page: 'task'; id: number }
  | { page: 'edit'; id: number }
  | { page: 'problems' };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (parts[0] === 'problems') return { page: 'problems' };
  if (parts[0] === 'p' && parts[1]) {
    if (parts[2] === 'new') return { page: 'new', project: parts[1], kind: parts[3] === 'feature' ? 'feature' : 'issue' };
    return { page: 'project', project: parts[1] };
  }
  if (parts[0] === 't' && Number(parts[1])) {
    return parts[2] === 'edit' ? { page: 'edit', id: Number(parts[1]) } : { page: 'task', id: Number(parts[1]) };
  }
  return { page: 'home' };
}

export const href = {
  /** The inbox: what needs the user, in every project. */
  home: '#/',
  project: (p: string) => `#/p/${encodeURIComponent(p)}`,
  newTask: (p: string, kind: Kind) => `#/p/${encodeURIComponent(p)}/new/${kind}`,
  task: (id: number) => `#/t/${id}`,
  edit: (id: number) => `#/t/${id}/edit`,
  problems: '#/problems',
};

export function go(to: string) {
  window.location.hash = to;
}

const LAST_PROJECT = 'pm.lastProject';

function rememberProject(p: string) {
  try {
    localStorage.setItem(LAST_PROJECT, p);
  } catch {
    // storage unavailable; not important
  }
}

export function lastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT);
  } catch {
    return null;
  }
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));
  const { data: projects, reload: reloadProjects } = useLoad(() => api.projects(), [], 'tasks', 'projects');
  // The projects carry the time of Claude's last call, which no live event announces: read them
  // again every minute while the tab is visible, and when it becomes visible.
  const reloadRef = useRef(reloadProjects);
  reloadRef.current = reloadProjects;
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void reloadRef.current();
    };
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const { data: problems } = useLoad(() => api.problemSummary(), [], 'problems');
  const openErrors = problems?.open_errors ?? 0;
  const [config, setConfig] = useState<AppConfig | null>(null);
  useEffect(() => {
    api.config().then(setConfig, () => setConfig(null));
  }, []);

  // A new object on every navigation, so each one is handled, even to a page of the same kind.
  useScrollRestoration(JSON.stringify(route));

  useEffect(() => {
    const onHash = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const current = route.page === 'project' || route.page === 'new' ? route.project : null;
  useEffect(() => {
    if (current) rememberProject(current);
  }, [current]);

  // The live-update stream is down: say so once it has been a moment, not on every blip.
  const connected = useConnected();
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    if (connected) {
      setReconnecting(false);
      return;
    }
    const t = setTimeout(() => setReconnecting(true), 3000);
    return () => clearTimeout(t);
  }, [connected]);

  const totalNeedsYou = projects?.reduce((n, p) => n + p.needs_you, 0) ?? 0;
  useEffect(() => setNeedsYouCount(totalNeedsYou), [totalNeedsYou]);

  // Outside the page: a dot on the tab's icon while anything needs you, and, when switched on,
  // a desktop notification when the count rises while the tab is in the background.
  const [canNotify] = useState(notifySupported);
  const [notifyOn, setNotifyOn] = useState(notifyWanted);
  const [notifyBlocked, setNotifyBlocked] = useState(false);
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!projects) return;
    setFavicon(totalNeedsYou > 0);
    if (shouldNotify(lastCount.current, totalNeedsYou, document.hidden, notifyOn)) {
      showNotification(needsYouText(projects), () => go(href.home));
    }
    lastCount.current = totalNeedsYou;
  }, [projects, totalNeedsYou, notifyOn]);

  async function toggleNotify() {
    setNotifyBlocked(false);
    if (notifyOn) {
      storeNotify(false);
      setNotifyOn(false);
    } else if (await allowNotifications()) {
      storeNotify(true);
      setNotifyOn(true);
    } else {
      setNotifyBlocked(true);
    }
  }

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href={href.home}>
          Plan desk
        </a>
        {projects && projects.length > 0 && (
          <a
            href={href.home}
            className={route.page === 'home' ? 'project inbox-link active' : 'project inbox-link'}
            aria-current={route.page === 'home' ? 'page' : undefined}
            title="Every task that waits for you, in all projects"
          >
            Needs you
            {totalNeedsYou > 0 && <span className="count">{totalNeedsYou}</span>}
          </a>
        )}
        {projects && projects.length > 0 && (
          <nav className="projects" aria-label="Projects">
            {projects.map((p) => (
              <a key={p.id} href={href.project(p.name)} className={p.name === current ? 'project active' : 'project'}>
                {p.name}
                {p.needs_you > 0 && (
                  <span className="count" title={`${p.needs_you} waiting for you`}>
                    {p.needs_you}
                  </span>
                )}
              </a>
            ))}
          </nav>
        )}
        {reconnecting && (
          <span className="reconnecting" role="status">
            Reconnecting…
          </span>
        )}
        <a
          href={href.problems}
          className={route.page === 'problems' ? 'project problems-link active' : 'project problems-link'}
          title={openErrors ? `${openErrors} open error${openErrors === 1 ? '' : 's'}` : 'Errors and warnings'}
        >
          Problems
          {openErrors > 0 && <span className="count count-danger">{openErrors}</span>}
        </a>
        {canNotify && (
          <button
            type="button"
            role="switch"
            aria-checked={notifyOn}
            className="notify-switch"
            title="A desktop notification when a task needs you and this tab is in the background"
            onClick={() => void toggleNotify()}
          >
            Notify me
          </button>
        )}
        {notifyBlocked && (
          <span className="notify-blocked" role="status">
            Notifications are blocked for this site in the browser's settings.
          </span>
        )}
        {config?.publicMode && (
          <form method="post" action="/logout" className="signout">
            <button type="submit" className="linkish">
              Sign out
            </button>
          </form>
        )}
      </header>
      <main className="main">
        <ProjectsContext.Provider value={projects}>
        {route.page === 'home' && projects && (projects.length === 0 ? <Welcome config={config} /> : <InboxPage />)}
        {/* Keyed: each project has its own filters and search. */}
        {route.page === 'project' && <TaskList key={route.project} project={route.project} />}
        {/* Keyed: a project's half-written task belongs to that project's form. */}
        {route.page === 'new' && <TaskForm key={route.project} project={route.project} kind={route.kind} />}
        {route.page === 'edit' && <TaskForm taskId={route.id} />}
        {/* Keyed: what is being typed on one task must not carry over to the next. */}
        {route.page === 'task' && <TaskDetailPage key={route.id} id={route.id} />}
        {route.page === 'problems' && <ProblemsPage />}
        </ProjectsContext.Provider>
      </main>
    </div>
  );
}

function Welcome({ config }: { config: AppConfig | null }) {
  const mcpUrl = config?.mcpUrl ?? `${window.location.origin}/mcp`;
  return (
    <section className="welcome">
      <h1>No projects yet</h1>
      <p>Projects appear here when Claude Code registers a repository.</p>
      <ol>
        {config?.publicMode ? (
          <li>
            Connect once. In claude.ai, open Settings → Connectors → Add custom connector and use this URL (for Claude Code
            on the web too):
            <pre className="cmd">{mcpUrl}</pre>
            Or, for the Claude Code CLI:
            <pre className="cmd">claude mcp add --transport http --scope user pm {mcpUrl}</pre>
            Both ask you to sign in with the owner password.
          </li>
        ) : (
          <li>
            Connect Claude Code once:
            <pre className="cmd">claude mcp add --transport http --scope user pm {mcpUrl}</pre>
          </li>
        )}
        <li>
          Open Claude Code in your repository and run <code>/pm:work</code>. It registers the repo here.
        </li>
        <li>Create issues and features in that project. Claude plans them and waits for you.</li>
      </ol>
    </section>
  );
}
