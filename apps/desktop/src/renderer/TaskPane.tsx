// The middle: a task. Its page is the web app's own, so a plan is read and accepted in one way only.
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { nameOf } from '../../../../web/src/builders.ts';
import { TaskDetailPage } from '../../../../web/src/pages/TaskDetail.tsx';
import { TaskForm } from '../../../../web/src/pages/TaskForm.tsx';
import { TaskList } from '../../../../web/src/pages/TaskList.tsx';
import { href } from '../../../../web/src/nav.ts';
import { ProjectsContext } from '../../../../web/src/projects.ts';
import type { AgentRun } from '../shared/bridge.ts';
import { stepWords } from '../shared/steps.ts';
import { AwayPage, AwayStrip, useAway } from './Away.tsx';
import { Head } from './ChatPane.tsx';
import { attempt, desk, runner, useDesk } from './desk.ts';
import { Feed, useFollow, useRunFeed } from './Feed.tsx';
import { clock, Empty } from './parts.tsx';
import { to, type Route } from './route.ts';
import { look } from './view.ts';

const Web = ({ children }: { children: ReactNode }) => (
  <div className="scroll">
    <div className="web">
      <div className="main">{children}</div>
    </div>
  </div>
);

const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
const ENDED: Record<string, string> = { ok: 'done', failed: 'failed', stopped: 'stopped', limit: 'usage limit' };
const label = (r: AgentRun) => `${day(r.started_at)}, ${clock(r.started_at)}: ${stepWords(r.step)} with ${nameOf(r.profile)}, ${r.running ? 'running' : (ENDED[r.outcome ?? ''] ?? 'ended')}`;

export function useRuns(task: number | null): AgentRun[] {
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const load = () => void desk.runs().then((all) => setRuns(all.filter((r) => task === null || r.task === task)), () => {});
  useEffect(load, [task]);
  useDesk((e) => e.type === 'state' && load());
  return runs;
}

/** What an agent did in one run. */
export function RunFeed({ run }: { run: AgentRun }) {
  const feed = useRunFeed(run.task, run.name, run.running);
  const follow = useFollow();
  return (
    <div className="scroll" ref={follow.ref}>
      <div className="col">
        <Feed feed={feed} root={null} live={run.running} actions={{ onFile: (path) => look(path.replace(/^.*\/worktrees\/[^/]+\/task-\d+\//, ''), 'changes') }} />
      </div>
    </div>
  );
}

export function TaskPane({ id, title, project }: { id: number; title: string; project: string }) {
  const view = runner.use();
  const runs = useRuns(id);
  const [work, setWork] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const run = runs.find((r) => r.name === chosen) ?? runs[0];
  const running = view?.status?.running.some((r) => r.task_id === id) ?? false;
  const stopped = view?.stopped.includes(id) ?? false;
  const lost = view?.lost.includes(id) ?? false;
  return (
    <>
      <Head
        title={title || `Task ${id}`}
        right={
          <div className="row">
            {running && (
              <button type="button" className="btn" onClick={() => void attempt(() => desk.stopRun(id))}>
                Stop the agent
              </button>
            )}
            {stopped && !running && (
              <button type="button" className="btn" onClick={() => void attempt(() => desk.startRun(id))}>
                {lost ? 'Build it again' : 'Let it go on'}
              </button>
            )}
          </div>
        }
      >
        Task {id}
        {project && (
          <>
            {' '}
            in <a href={href.project(project)}>{project}</a>
          </>
        )}
        {stopped && !running && (lost ? ', its work was only in the deleted folder' : ', stopped by you')}
      </Head>
      {runs.length > 0 && (
        <div className="switch">
          <div role="tablist" aria-label="The task, or the agent's work on it">
            <button type="button" role="tab" aria-selected={!work} onClick={() => setWork(false)}>
              Task
            </button>
            <button type="button" role="tab" aria-selected={work} onClick={() => setWork(true)}>
              Agent's work
            </button>
          </div>
          {work && (
            <select aria-label="Run" value={run?.name} onChange={(e) => setChosen(e.target.value)}>
              {runs.map((r) => (
                <option key={r.name} value={r.name}>
                  {label(r)}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {work && run ? (
        <RunFeed key={run.name} run={run} />
      ) : (
        <Web>
          <TaskDetailPage key={id} id={id} />
        </Web>
      )}
    </>
  );
}

function ProjectPane({ project }: { project: string }) {
  const away = useAway(project);
  const tasks = useContext(ProjectsContext)?.find((p) => p.name === project)?.task_count ?? 0;
  if (away && !tasks)
    return (
      <>
        <Head title={project} />
        <AwayPage project={project} away={away} />
      </>
    );
  return (
    <>
      <Head
        title={project}
        right={
          !away && (
            <a className="btn" href={to.newChat(project)}>
              New chat
            </a>
          )
        }
      >
        Its tasks. A task is planned first, and built after you accept the plan.
      </Head>
      {away && <AwayStrip project={project} away={away} />}
      <Web>
        <TaskList key={project} project={project} />
      </Web>
    </>
  );
}

export function WebPane({ route }: { route: Extract<Route, { page: 'project' | 'new-task' | 'edit' }> }) {
  if (route.page === 'project') return <ProjectPane key={route.project} project={route.project} />;
  return (
    <>
      <Head title={route.page === 'edit' ? `Edit task ${route.id}` : route.kind === 'feature' ? 'New feature' : 'New issue'}>{route.page === 'new-task' && route.project}</Head>
      <Web>{route.page === 'edit' ? <TaskForm taskId={route.id} /> : <TaskForm key={route.project} project={route.project} kind={route.kind} />}</Web>
    </>
  );
}

/** Every run on this Mac, newest first. */
export function RunsPane({ task, name }: { task: number | null; name: string | null }) {
  const runs = useRuns(null);
  const run = runs.find((r) => r.task === task && r.name === name) ?? null;
  return (
    <>
      <Head title="Past runs">What the runner's agents did on this Mac, task by task</Head>
      <div className="runs">
        <nav aria-label="Runs">
          {runs.map((r) => (
            <a key={`${r.task}/${r.name}`} className="item" href={to.run(r.task, r.name)} aria-current={r === run}>
              <b>{r.title}</b>
              <small>
                <span className="cut">
                  {r.project}, {label(r)}
                </span>
              </small>
            </a>
          ))}
          {!runs.length && <p className="muted">Nothing has run yet.</p>}
        </nav>
        <section>
          {run ? (
            <>
              <div className="row bar">
                <span className="grow">{label(run)}</span>
                <a className="btn" href={href.task(run.task)}>
                  Open the task
                </a>
              </div>
              <RunFeed key={run.name} run={run} />
            </>
          ) : (
            <Empty title="Choose a run">
              <p>You see what the agent thought, said and did, step by step.</p>
            </Empty>
          )}
        </section>
      </div>
    </>
  );
}
