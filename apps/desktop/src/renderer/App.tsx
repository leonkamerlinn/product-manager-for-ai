// The window: tasks and chats, the conversation, and the code.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onSignedOut, useLoad } from '../../../../web/src/api.ts';
import { ProjectsContext } from '../../../../web/src/projects.ts';
import type { Place } from '../shared/bridge.ts';
import { Deleting } from './Away.tsx';
import { ChatPane, Head, NewChat } from './ChatPane.tsx';
import { code } from './code.ts';
import { attempt, desk, remember, remembered, runner, said, useDesk } from './desk.ts';
import { FromGitHub } from './FromGitHub.tsx';
import { leadsTo } from './links.ts';
import { NewProject } from './NewProject.tsx';
import { Empty, Guarded, Icon } from './parts.tsx';
import { QuickOpen } from './QuickOpen.tsx';
import { RightPane } from './RightPane.tsx';
import { placeOf, to, useRoute, type Route } from './route.ts';
import { Settings } from './Settings.tsx';
import { Sidebar } from './Sidebar.tsx';
import { RunsPane, TaskPane, WebPane } from './TaskPane.tsx';
import { branching, drawer, elsewhere, LIST, list, look, looking, quickOpen, root, searching, setList, setShare, share, tab, turnTo, wide } from './view.ts';

/** Pages that take the whole room beside the list. */
const alone = (route: Route) => ['settings', 'runs', 'new-project'].includes(route.page);
/** Pages that Plan desk itself answers. */
const fromDesk = (route: Route) => ['task', 'edit', 'project', 'new-task'].includes(route.page);

function Note() {
  const now = said.use();
  const left = list.use();
  useEffect(() => {
    if (!now || now.wrong) return;
    const timer = setTimeout(() => said.set((s) => (s === now ? null : s)), 6000);
    return () => clearTimeout(timer);
  }, [now]);
  if (!now) return null;
  return (
    <div className={now.wrong ? 'said wrong' : 'said'} role={now.wrong ? 'alert' : 'status'} style={{ '--list': `${left}px` } as React.CSSProperties}>
      <p>{now.text}</p>
      <button type="button" className="icon" aria-label="Close" onClick={() => said.set(null)}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** The line between two columns: it is dragged, moved with the arrow keys, and put back with a double click. */
function Line({ id, label, now, least, most, usual, step, set, at }: {
  id: string;
  label: string;
  now: number;
  least: number;
  most: number;
  usual: number;
  step: number;
  set: (value: number) => void;
  /** What the mouse means there: `x` is counted from the window's left side. */
  at: (x: number, room: number) => number;
}) {
  return (
    <div
      id={id}
      className="line"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(now)}
      aria-valuemin={least}
      aria-valuemax={most}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') set(now - step);
        if (e.key === 'ArrowRight') set(now + step);
      }}
      onDoubleClick={() => set(usual)}
      onPointerDown={(e) => {
        const bar = e.currentTarget;
        const room = bar.parentElement!.getBoundingClientRect();
        bar.setPointerCapture(e.pointerId);
        const move = (m: PointerEvent) => set(at(m.clientX - room.left, room.width));
        const end = () => {
          bar.removeEventListener('pointermove', move);
          bar.removeEventListener('pointerup', end);
          bar.removeEventListener('pointercancel', end);
        };
        bar.addEventListener('pointermove', move);
        bar.addEventListener('pointerup', end);
        bar.addEventListener('pointercancel', end);
      }}
    />
  );
}

export function App() {
  const route = useRoute();
  const view = runner.use();
  const full = wide.use();
  const open = drawer.use();
  const part = share.use();
  const left = list.use();
  const quick = quickOpen.use();
  const looked = looking.use();
  const [signedIn, setSignedIn] = useState(true);
  /** A new one after each sign-in: everything asks again. */
  const [session, setSession] = useState(0);
  const [last, setLast] = useState(() => remembered('project'));
  const [folder, setFolder] = useState<Place | null>(null);

  useEffect(() => {
    onSignedOut(() => setSignedIn(false));
    return () => onSignedOut(null);
  }, []);
  const { data: projects, reload, error } = useLoad(() => api.projects(), [session], 'tasks', 'projects');
  const { data: waiting } = useLoad(() => api.needsYou(), [session], 'tasks', 'desk-needs-you');
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // They carry the time of an agent's last call, which nothing announces.
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === 'visible' && void reloadRef.current(), 60_000);
    return () => clearInterval(timer);
  }, []);

  const taskId = route.page === 'task' || route.page === 'edit' ? route.id : null;
  const { data: detail } = useLoad(() => (taskId === null ? Promise.resolve(null) : api.task(taskId)), [taskId, session], 'tasks', taskId === null ? undefined : `desk-task:${taskId}`);

  const task = detail && detail.task.id === taskId ? { id: detail.task.id, title: detail.task.title, project: detail.project.name } : null;

  // A project named by the page, or the one of the page before. One that is gone is not it.
  const known = view?.projects ?? [];
  // A chat can only start in one that is here; the page of a project is there for any.
  const named = 'project' in route && !(route.page === 'new' && view && !known.includes(route.project ?? '')) ? route.project : null;
  const usual = named ?? (last && (!view || known.includes(last)) ? last : (known[0] ?? null));
  const place = placeOf(route, { chats: view?.chats ?? [], task, project: usual, looking: looked });
  const project = place?.project ?? null;
  useEffect(() => {
    if (!project) return;
    setLast(project);
    remember('project', project);
  }, [project]);

  // One place for every link, in the agent's words, a plan or a task: none of them loads the page anew.
  useEffect(() => {
    const follow = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!link || e.defaultPrevented) return;
      const leads = leadsTo(link.getAttribute('href')!, root.get());
      if (leads === undefined) return;
      e.preventDefault();
      if (!leads) return;
      if ('web' in leads) void desk.openLink(leads.web);
      // In a chat, what the agent did to the file comes first.
      else look(leads.file, link.closest('.words') && !leads.line ? 'changes' : 'files', leads.line);
    };
    document.addEventListener('click', follow);
    return () => document.removeEventListener('click', follow);
  }, []);

  // A click, or typing into a field: whatever comes up beside it later leaves the keyboard there.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof Element && e.target.closest('input, textarea') && !e.target.closest('.code, .shell') && elsewhere();
    document.addEventListener('pointerdown', elsewhere, true);
    document.addEventListener('keydown', typing, true);
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true);
      document.removeEventListener('keydown', typing, true);
    };
  }, []);

  const count = (waiting?.length ?? 0) + (view?.chats.filter((c) => c.state === 'asking').length ?? 0);
  useEffect(() => void desk.badge(count), [count]);
  useEffect(() => drawer.set(false), [route]);
  useEffect(() => {
    if (route.page !== 'browser') return;
    void desk.about().then(({ server }) => desk.openLink(`${server.replace(/\/+$/, '')}/${route.hash}`));
    window.history.back();
  }, [route]);

  useDesk((e) => {
    if (e.type === 'signed-out') setSignedIn(false);
    if (e.type === 'signed-in') {
      setSignedIn(true);
      setSession((n) => n + 1);
    }
    if (e.type === 'go') window.location.hash = e.to;
    if (e.type !== 'menu') return;
    const showCode = () => {
      if (alone(route)) window.location.hash = to.newChat(usual ?? undefined);
      if (matchMedia('(max-width: 1080px)').matches) wide.set(true);
    };
    const show = (name: 'changes' | 'files' | 'terminal' | 'preview') => {
      showCode();
      turnTo(name);
    };
    switch (e.action) {
      case 'new-chat':
        wide.set(false);
        window.location.hash = to.newChat(usual ?? undefined);
        break;
      case 'new-task':
        wide.set(false);
        if (usual) window.location.hash = `#/p/${encodeURIComponent(usual)}/new/issue`;
        break;
      case 'quick-open':
        if (folder) quickOpen.set(true);
        break;
      case 'search':
        searching.set(true);
        show('files');
        break;
      case 'changes':
      case 'files':
      case 'terminal':
      case 'preview':
        if (e.action === 'files') searching.set(false);
        show(e.action);
        break;
      case 'branches':
        if (!place) break;
        showCode();
        branching.set((is) => !is);
        break;
      case 'wide':
        if (!alone(route)) wide.set(!wide.get());
        break;
      case 'close-tab':
        // The file on top; without one it is the window.
        if (!folder || alone(route) || tab.get() !== 'files' || !code.of(folder).current) void desk.closeWindow();
        break;
      case 'reload-preview':
        if (folder && !alone(route) && tab.get() === 'preview') void attempt(() => desk.reloadPreview(folder));
        break;
      case 'settings':
      case 'runs':
      case 'new-project':
        window.location.hash = { settings: to.settings, runs: to.runs, 'new-project': to.newProject }[e.action];
        break;
      case 'save':
        break;
    }
  });

  const pickProject = useCallback((name: string) => (window.location.hash = to.newChat(name)), []);
  const solo = alone(route);
  return (
    <ProjectsContext.Provider value={projects}>
      <div id="app" className={`${full && !solo ? 'wide' : ''} ${solo ? 'solo' : ''} ${open ? 'nav' : ''}`} style={{ '--share': part, '--list': `${left}px` } as React.CSSProperties}>
        <Guarded name="The list">
          <Sidebar key={session} route={route} projects={projects} problem={signedIn ? error : null} />
        </Guarded>
        {open && <button type="button" className="veil" aria-label="Hide tasks and chats" onClick={() => drawer.set(false)} />}
        <main id="mid" aria-label="Conversation" inert={full && !solo}>
          <Guarded name="This page" key={`${route.page}/${'id' in route ? route.id : ''}/${session}`}>
            {!signedIn && fromDesk(route) ? (
              <>
                <Head title="Plan desk" />
                <Empty title="Sign in to Plan desk">
                  <p>Tasks and plans are kept there. Your chats work without it.</p>
                  <button type="button" className="btn ink" onClick={() => void desk.signIn()}>
                    Sign in
                  </button>
                </Empty>
              </>
            ) : route.page === 'chat' ? (
              <ChatPane key={route.id} id={route.id} />
            ) : route.page === 'task' ? (
              <TaskPane key={route.id} id={route.id} title={task?.title ?? ''} project={task?.project ?? ''} />
            ) : route.page === 'project' || route.page === 'new-task' || route.page === 'edit' ? (
              <WebPane route={route} />
            ) : route.page === 'settings' ? (
              <Settings />
            ) : route.page === 'runs' ? (
              <RunsPane task={route.task} name={route.name} />
            ) : route.page === 'new-project' ? (
              route.from === 'github' ? <FromGitHub key={route.clones ?? ''} project={route.clones} /> : <NewProject />
            ) : (
              <NewChat project={usual} onProject={pickProject} />
            )}
          </Guarded>
        </main>
        <Line id="edge" label="Width of the list" now={left} least={LIST.least} most={LIST.most} usual={LIST.usual} step={16} set={setList} at={(x) => x} />
        {!solo && <Line id="divider" label="Width of the conversation" now={part * 100} least={25} most={75} usual={47} step={2} set={(v) => setShare(v / 100)} at={(x, room) => ((x - left) / (room - left)) * 100} />}
        {!solo && <RightPane asked={place} beside={route.page === 'project'} onFolder={setFolder} />}
      </div>
      {quick && folder && <QuickOpen place={folder} onClose={() => quickOpen.set(false)} />}
      <Deleting />
      <Note />
    </ProjectsContext.Provider>
  );
}
