import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentEntry, AgentViewSummary, GitView, GitViewFile } from '../../../server/domain/types.ts';
import { api, onAgentEvent } from '../api.ts';
import { diffRows, following, groupRuns, openAfter, toolName, type RunGroup } from '../agentView.ts';
import { ago } from '../time.ts';
import { AgentViewInfo } from './Explanations.tsx';

interface Props {
  taskId: number;
  summary: AgentViewSummary;
  /** A runner's agent works on the task now. */
  running: boolean;
}

/**
 * The runner's agent at work on this task (Activity) and the task's git state (Changes). Side by
 * side on a wide screen, two tabs on a narrow one. New entries come in on the live stream's agent
 * events; the list follows the newest one until you scroll up.
 */
export function AgentView({ taskId, summary, running }: Props) {
  const [entries, setEntries] = useState<AgentEntry[]>([]);
  const [git, setGit] = useState<GitView | null>(null);
  const [tab, setTab] = useState<'activity' | 'changes'>('activity');
  const [error, setError] = useState<string | null>(null);
  // Open while a run goes; it never closes by itself, and what the owner closes stays closed.
  const [open, setOpen] = useState(running);
  const wasRunning = useRef(running);
  useEffect(() => {
    setOpen((was) => openAfter({ open: was, running, wasRunning: wasRunning.current }));
    wasRunning.current = running;
  }, [running]);
  // Nothing is loaded before the section is first opened: a closed section costs a phone nothing.
  const [seen, setSeen] = useState(running);
  useEffect(() => {
    if (open) setSeen(true);
  }, [open]);

  const lastId = useRef(0);
  const busy = useRef({ feed: false, git: false });
  const again = useRef({ feed: false, git: false });

  /** One part, once at a time: the feed after the last entry the page has (500 a call), or the newest git view. */
  const load = useCallback(
    async (part: 'feed' | 'git') => {
      if (busy.current[part]) {
        again.current[part] = true;
        return;
      }
      busy.current[part] = true;
      try {
        do {
          again.current[part] = false;
          if (part === 'git') setGit((await api.gitView(taskId)).view);
          else
            for (;;) {
              const page = await api.agentEntries(taskId, lastId.current);
              if (page.entries.length) {
                lastId.current = page.entries.at(-1)!.id;
                setEntries((had) => [...had, ...page.entries]);
              }
              if (!page.more) break;
            }
          setError(null);
        } while (again.current[part]);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        busy.current[part] = false;
      }
    },
    [taskId],
  );

  useEffect(() => {
    if (!seen) return;
    lastId.current = 0;
    setEntries([]);
    setGit(null);
    void load('feed');
    void load('git');
    // A feed batch fetches the feed's new entries; a snapshot the git view; a reconnect both.
    return onAgentEvent((id, part) => {
      if (id !== null && id !== taskId) return;
      if (part !== 'git') void load('feed');
      if (part !== 'feed') void load('git');
    });
  }, [taskId, load, seen]);

  const runs = useMemo(() => groupRuns(entries), [entries]);

  return (
    <details className="block agent-view" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <h2>
          Agent {running && <span className="agent-live" aria-label="working now" title="Working now" />}
          <span className="small muted agent-count">
            {summary.runs} {summary.runs === 1 ? 'run' : 'runs'}
            {summary.last_at && ` · ${ago(summary.last_at)}`}
          </span>
        </h2>
      </summary>
      <AgentViewInfo />
      {error && <p className="error small">Couldn't load the agent's activity: {error}</p>}
      <div className="agent-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'activity'} className={tab === 'activity' ? 'active' : ''} onClick={() => setTab('activity')}>
          Activity
        </button>
        <button type="button" role="tab" aria-selected={tab === 'changes'} className={tab === 'changes' ? 'active' : ''} onClick={() => setTab('changes')}>
          Changes{git ? ` (${git.files.length})` : ''}
        </button>
      </div>
      <div className="agent-grid">
        <div className={`agent-panel${tab === 'activity' ? '' : ' agent-panel-away'}`}>
          <Activity runs={runs} running={running} />
        </div>
        <div className={`agent-panel${tab === 'changes' ? '' : ' agent-panel-away'}`}>
          <Changes view={git} />
        </div>
      </div>
    </details>
  );
}

function Activity({ runs, running }: { runs: RunGroup[]; running: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const count = runs.reduce((n, r) => n + r.entries.length, 0);

  // New entries keep the list at its bottom, unless the owner scrolled up to read.
  useLayoutEffect(() => {
    if (atEnd && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [count, atEnd]);

  if (!runs.length) return <p className="muted small">Nothing yet.</p>;
  return (
    <>
      <div className="agent-activity" ref={box} onScroll={(e) => setAtEnd(following(e.currentTarget))}>
        {[...runs].reverse().map((run, i, all) => (
          <details key={run.runId} className="agent-run" open={i === all.length - 1 || undefined}>
            <summary>
              <strong>{run.label}</strong>
              <span className="small muted">
                {[run.profile, run.model, run.effort, ago(run.startedAt)].filter(Boolean).join(' · ')}
                {run.durationMs !== null && ` · ${Math.max(1, Math.round(run.durationMs / 60000))} min`}
              </span>
              {run.outcome && <span className={`agent-outcome agent-outcome-${run.outcome}`}>{OUTCOME[run.outcome] ?? run.outcome}</span>}
            </summary>
            <ol className="agent-entries">
              {run.entries.map((e) => (
                <Entry key={e.id} entry={e} />
              ))}
              {!run.endedAt && running && i === all.length - 1 && <li className="agent-working muted small">● working…</li>}
            </ol>
            {run.detail && <p className="small muted">{run.detail}</p>}
          </details>
        ))}
      </div>
      {!atEnd && (
        <button type="button" className="linkish small" onClick={() => setAtEnd(true)}>
          Jump to latest
        </button>
      )}
    </>
  );
}

const OUTCOME: Record<string, string> = { ok: 'done', failed: 'failed', stopped: 'stopped', limit: 'usage limit' };

const str = (v: unknown) => (typeof v === 'string' ? v : '');

function toolIcon(name: string): string {
  if (name === 'Bash') return '▶';
  if (name === 'Read') return '📄';
  if (name === 'Grep' || name === 'Glob') return '🔎';
  if (name.startsWith('mcp__')) return '🔧';
  return '🛠';
}

/** One entry: a line with its icon; long text, an output or a diff folded under it. */
function Entry({ entry: e }: { entry: AgentEntry }) {
  const d = e.data;
  switch (e.kind) {
    case 'thinking':
      return <Line icon="💭" className="agent-thinking" text={str(d.text)} />;
    case 'text':
      return <Line icon="💬" text={str(d.text)} />;
    case 'tool': {
      const name = str(d.name);
      return <Line icon={toolIcon(name)} label={toolName(name)} text={str(d.summary)} mono={name === 'Bash'} />;
    }
    case 'edit':
      return (
        <li className="agent-entry">
          <details>
            <summary>
              <span className="agent-icon">✏️</span> {str(d.name)} <code>{str(d.file)}</code>{' '}
              <span className="small">
                <span className="agent-add">+{Number(d.added) || 0}</span> <span className="agent-del">−{Number(d.removed) || 0}</span>
              </span>
            </summary>
            {str(d.diff) ? <Diff text={str(d.diff)} /> : <p className="small muted">A secret file: its change is not shown.</p>}
          </details>
        </li>
      );
    case 'result':
      return <Line icon={d.ok === false ? '⚠️' : '↳'} className={`agent-result${d.ok === false ? ' agent-failed' : ''}`} text={str(d.text) || (d.ok === false ? 'failed' : 'done')} mono />;
    case 'gate':
      return d.passed ? (
        <Line icon="✅" text="The hand-in check passed." />
      ) : (
        <Line icon="⛔" className="agent-failed" label="The hand-in check refused" text={str(d.text)} mono />
      );
    default:
      return null;
  }
}

/** A line of the feed; text past its first line folds away. */
function Line({ icon, label, text, className = '', mono = false }: { icon: string; label?: string; text: string; className?: string; mono?: boolean }) {
  const [first, ...rest] = text.split('\n');
  const head = (
    <>
      <span className="agent-icon">{icon}</span> {label && <strong>{label} </strong>}
      {mono ? <code>{first}</code> : <span>{first}</span>}
    </>
  );
  return (
    <li className={`agent-entry ${className}`}>
      {rest.length ? (
        <details>
          <summary>{head}</summary>
          <pre className="agent-more">{rest.join('\n')}</pre>
        </details>
      ) : (
        head
      )}
    </li>
  );
}

function Diff({ text }: { text: string }) {
  return (
    <div className="diff">
      {diffRows(text)
        // git's own header lines say again what the row above says
        .filter((row) => row.kind !== 'meta')
        .map((row, i) => (
        <div key={i} className={`diff-line agent-diff-${row.kind}${row.kind === 'add' ? ' diff-add' : row.kind === 'del' ? ' diff-del' : ''}`}>
          <span className="diff-mark">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ''}</span>
          <span>{row.kind === 'add' || row.kind === 'del' ? row.text.slice(1) : row.text}</span>
        </div>
      ))}
    </div>
  );
}

function Changes({ view }: { view: GitView | null }) {
  if (!view) return <p className="muted small">No git view yet: it comes after the agent first changes a file.</p>;
  return (
    <div className="agent-changes">
      <p>
        <code className="git-branch">{view.branch}</code> ← <code>{view.base}</code>
        <span className="small muted">
          {' '}
          · {view.ahead} ahead · {view.behind} behind
        </span>
      </p>
      <p className="small muted">
        Folder <code title={view.worktree}>{view.worktree}</code>
        {view.uncommitted > 0 && ` · ${view.uncommitted} not committed`} · updated {ago(view.at)}
      </p>
      {view.commits.length > 0 && (
        <ul className="agent-commits small">
          {view.commits.map((c) => (
            <li key={c.sha}>
              <code>{c.sha.slice(0, 7)}</code> {c.subject} <span className="muted">· {ago(c.at)}</span>
            </li>
          ))}
        </ul>
      )}
      {view.files.length === 0 ? (
        <p className="muted small">No changes against {view.base}.</p>
      ) : (
        <ul className="agent-files">
          {view.files.map((f) => (
            <FileRow key={f.path} file={f} />
          ))}
        </ul>
      )}
      {view.cut && <p className="small muted">Some diffs are too large to show here.</p>}
    </div>
  );
}

const STATUS: Record<string, string> = { M: 'changed', A: 'added', D: 'deleted', R: 'renamed', U: 'unmerged' };

function FileRow({ file: f }: { file: GitViewFile }) {
  const counts =
    f.added !== null || f.removed !== null ? (
      <span className="small">
        <span className="agent-add">+{f.added ?? 0}</span> <span className="agent-del">−{f.removed ?? 0}</span>
      </span>
    ) : null;
  const why = f.binary ? 'A binary file: no diff.' : f.cut ? 'Too large to show here.' : 'A secret file: its diff is not shown.';
  return (
    <li>
      <details>
        <summary>
          <span className={`agent-status agent-status-${f.status}`} title={STATUS[f.status]}>
            {f.status}
          </span>{' '}
          <code>{f.path}</code> {counts} {f.uncommitted && <span className="agent-badge small">not committed</span>}
        </summary>
        {f.diff ? <Diff text={f.diff} /> : <p className="small muted">{why}</p>}
      </details>
    </li>
  );
}
