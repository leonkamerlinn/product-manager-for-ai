import { useContext, useEffect, useRef, useState } from 'react';
import { api, fileUrl, useLoad, type RunnerPrompt } from '../api.ts';
import { go, href } from '../nav.ts';
import { ByClaudeTag, HoldTag, KindTag, PriorityPicker, PriorityTag, RunTag, StatusBadge } from '../components/Status.tsx';
import { TagList, TagPicker, toggleTag } from '../components/Tags.tsx';
import { Markdown, when } from '../components/Markdown.tsx';
import { QuestionCard } from '../components/QuestionCard.tsx';
import { SectionHelper } from '../components/HelperPanel.tsx';
import { pendingCheck, ReplyPanel, useReply } from '../components/ReplyPanel.tsx';
import { ReplyBar } from '../components/ReplyBar.tsx';
import { ClaudePresence } from '../components/Presence.tsx';
import { AutoDoneInfo, BuilderInfo, DraftInfo, ExecutionInfo, FillAnswersInfo, HoldInfo, PriorityInfo, ReviewInfo, RunnerInfo } from '../components/Explanations.tsx';
import { Comments, useCommentDraft } from '../components/Comments.tsx';
import { ImageStrip } from '../components/ImageStrip.tsx';
import { useImageViewer } from '../components/ImageViewer.tsx';
import { PlanDiff } from '../components/PlanDiff.tsx';
import { currentSteps, TestChecklist, useResultDrafts } from '../components/TestChecklist.tsx';
import { GitLine } from '../components/Git.tsx';
import { HandIns, ReviewWord, ShowNow } from '../components/HandIns.tsx';
import { LoadError, RefreshNotice } from '../components/LoadState.tsx';
import { reveal } from '../scroll.ts';
import { usePageTitle } from '../title.ts';
import { nextNeedsYou, turn, waitsForClaude, type Turn } from '../turn.ts';
import { canReopen, justReopened, reopenEffect } from '../reopen.ts';
import { elsewhereLine } from '../inbox.ts';
import { taskNotes, unseenNote } from '../notes.ts';
import { blockingOf, closedBlockers, parseTaskNumbers, startsWhen } from '../hold.ts';
import { buildChoices, builderOf, claudeCould, type BuildChoices } from '../builders.ts';
import { partText, reviewValue, toReviewChoice } from '../handIns.ts';
import { ProjectsContext, useProjectInfo } from '../projects.ts';
import {
  AGENT_MODELS,
  EFFORT_LEVELS,
  type AgentModel,
  type Builder,
  type BuilderChoice,
  type AgentProfile,
  type ClaudeView,
  type EffortLevel,
  type ExecutionConfig,
  type Hold,
  type MessageKind,
  type Priority,
  type RelatedTask,
  type ReviewChoice,
  type Reviewer,
  type RevisionDetail,
  type Runtime,
  type Status,
  type Tag,
  type TaskDetail,
  type TaskPage,
} from '../../../server/domain/types.ts';

function explain(d: TaskDetail): string {
  // A closed task that was just reopened is back where it was; say that it is back.
  return justReopened(d) === 'closed' ? `Reopened. ${explainStatus(d)}` : explainStatus(d);
}

function explainStatus(d: TaskDetail): string {
  const { task } = d;
  const latest = d.revisions.at(-1);
  const answered = latest?.questions.filter((q) => q.answer?.text.trim()).length ?? 0;
  const unreadNote = d.messages.some((m) => m.kind === 'note' && !m.delivered_at);
  const notRead = unreadNote ? " It hasn't read your message yet." : '';
  switch (task.status) {
    case 'draft':
      return task.released
        ? 'Queued. Claude picks it up next and writes a plan.'
        : d.by_claude
          ? "Claude filed this draft. It can read it but won't work on it until you send it."
          : "Only you can see this draft. Send it to Claude when it's ready.";
    case 'planning':
      return d.revisions.length
        ? d.messages.at(-1)?.delivered_at
          ? 'Claude read your reply and is revising the plan.'
          : "Claude hasn't read your reply yet."
        : `Claude is reading the task and writing a plan.${notRead}`;
    case 'waiting_for_me':
      return latest!.questions.length
        ? `Plan revision ${latest!.number} is ready. ${answered} of ${latest!.questions.length} questions answered.`
        : `Plan revision ${latest!.number} is ready. No questions this time.`;
    case 'plan_accepted': {
      if (!d.hold?.active) return builderOf(d) === 'Claude' ? 'You accepted the plan. Claude starts implementing when it picks this up.' : `You accepted the plan. The runner starts ${builderOf(d)} on it.`;
      const closed = closedBlockers(d.hold).map((id) => `#${id}`);
      const stuck = closed.length
        ? ` ${closed.join(', ')} ${closed.length > 1 ? 'are' : 'is'} closed and will not be done: change the hold, or reopen ${closed.length > 1 ? 'them' : 'it'}.`
        : '';
      return `You accepted the plan. It is on hold: ${builderOf(d)} starts ${startsWhen(blockingOf(d.hold))}.${stuck}${notRead}`;
    }
    case 'in_progress':
      return `${partText(d) ?? 'Claude is implementing the accepted plan.'}${notRead}`;
    case 'needs_review': {
      const check = pendingCheck(d);
      if (check) {
        return check.delivered_at ? 'Claude is checking your results.' : "You asked Claude to check your results. It hasn't read them yet.";
      }
      if (justReopened(d) === 'done') {
        return 'You reopened this task. Write what is wrong as a comment and press Request changes, or mark it done again.';
      }
      // Claude's answer to the latest message, if that was a check.
      const answer = d.checks.find((c) => c.message_id === d.messages.at(-1)?.id);
      if (answer) {
        return answer.ok
          ? 'Claude checked your results: everything looks right. Mark it done.'
          : 'Claude found a problem in your results. Read its answer, then request changes or mark it done.';
      }
      if (currentSteps(d).length) {
        return d.revisions.length
          ? "Claude says it's done. Go through the test steps, then mark it done or send the results."
          : 'Claude asks you to test this. Go through the steps, then mark it done or send the results.';
      }
      return "Claude says it's done. Test it, then mark it done or request changes.";
    }
    case 'done':
      if (d.auto_done?.used_at) return 'Done. Claude finished it and marked it done, as you allowed.';
      return d.checks.some((c) => c.marked_done) ? 'Done. Claude checked your results and marked it done.' : 'Done.';
    case 'closed':
      return d.closed?.reason ? `You closed this task: ${d.closed.reason}` : "You closed this task. Claude won't work on it.";
  }
}

const REV_STATE: Record<string, string> = {
  open: 'waiting for you',
  accepted: 'accepted',
  changes_requested: 'changes requested',
  superseded: 'superseded',
};

const MSG_LABEL: Record<MessageKind, string> = {
  revise: 'You requested changes',
  accept: 'You accepted the plan',
  review_changes: 'You requested changes after review',
  note: 'You sent a message',
  check: 'You asked Claude to check',
  check_done: 'You asked Claude to check and mark it done',
};

/** Local answer drafts, saved shortly after you stop typing. */
function useAnswerDrafts() {
  const [local, setLocal] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const pending = useRef(new Map<number, string>());
  const inflight = useRef(new Set<Promise<unknown>>());

  function save(qid: number) {
    const text = pending.current.get(qid);
    if (text === undefined) return;
    pending.current.delete(qid);
    const p = api
      .saveAnswer(qid, text)
      .then(() => setError(null))
      .catch((e: Error) => setError(e.message));
    inflight.current.add(p);
    void p.finally(() => inflight.current.delete(p));
  }

  function change(qid: number, text: string) {
    setLocal((prev) => ({ ...prev, [qid]: text }));
    pending.current.set(qid, text);
    clearTimeout(timers.current.get(qid));
    timers.current.set(
      qid,
      setTimeout(() => save(qid), 500),
    );
  }

  async function flush() {
    for (const [qid, t] of timers.current) {
      clearTimeout(t);
      save(qid);
    }
    timers.current.clear();
    await Promise.all(inflight.current);
  }

  return { local, change, flush, error };
}

/**
 * Tags are labels only, so they can be edited in any status. Each toggle saves at once. The picker
 * shows your selection right away and saves in order, so quick clicks don't overwrite each other.
 */
function TagEditor({ taskId, tags }: { taskId: number; tags: Tag[] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<Tag[] | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const shown = local ?? tags;
  // The selection the next toggle applies to: updated synchronously, unlike state.
  const latest = useRef(shown);
  if (pending.current === 0) latest.current = shown;

  // Once every save is done and the server's tags arrive, show those again.
  const serverKey = tags.join(',');
  useEffect(() => {
    if (pending.current === 0) setLocal(null);
  }, [serverKey]);

  function toggle(tag: Tag) {
    const next = toggleTag(latest.current, tag);
    latest.current = next;
    setLocal(next);
    pending.current += 1;
    queue.current = queue.current
      .then(() => api.setTags(taskId, next))
      .then(() => setError(null))
      .catch((e: Error) => setError(e.message))
      .finally(() => {
        pending.current -= 1;
      });
  }

  return (
    <div className="tag-editor">
      <TagList tags={shown} />
      <button type="button" className="linkish small" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Done' : shown.length ? 'Edit tags' : 'Add tags'}
      </button>
      {open && <TagPicker value={shown} onToggle={toggle} />}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** High / Normal / Low, in any status. Claude takes higher priority first within each stage. */
function PriorityEditor({ taskId, priority }: { taskId: number; priority: Priority }) {
  const [value, setValue] = useState(priority);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // The server's value when it changes, except while a save is on its way: a live update from before
  // the save would flip it back. Not when the save ends: the prop is still the old value until the reload.
  useEffect(() => {
    if (!busy.current) setValue(priority);
  }, [priority]);

  async function change(next: Priority) {
    // Checked synchronously: two clicks before the page re-renders would otherwise both go out.
    if (busy.current) return;
    busy.current = true;
    const before = value;
    setValue(next);
    setError(null);
    try {
      setValue((await api.setPriority(taskId, next)).priority);
    } catch (e) {
      setValue(before);
      setError((e as Error).message);
    } finally {
      busy.current = false;
    }
  }

  return (
    <div className="prio-editor">
      <span className="muted small">Priority</span>
      {/* One save at a time (the busy guard), so a quick second click can't leave the page showing the
          wrong one. Not disabled meanwhile, so keyboard focus stays on the switch. */}
      <PriorityPicker value={value} onChange={change} />
      <PriorityInfo />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

const RUN_BY: [AgentProfile | '', string][] = [
  ['', "Runner's default"],
  ['claude', 'claude'],
  ['claude2', 'claude2'],
  ['manual', 'Me by hand'],
];

/** Who runs the task, and with which model and effort. It changes who picks the task up, never the flow. */
function ExecutionEditor({ taskId, execution }: { taskId: number; execution: ExecutionConfig }) {
  const [value, setValue] = useState(execution);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // The server's value when it changes, except while a save is on its way (as in PriorityEditor).
  useEffect(() => {
    if (!busy.current) setValue(execution);
  }, [execution.agent_profile, execution.model, execution.effort_level]);

  async function change(patch: Partial<ExecutionConfig>) {
    if (busy.current) return;
    busy.current = true;
    const before = value;
    const next = { ...value, ...patch };
    setValue(next);
    setError(null);
    try {
      setValue((await api.setExecution(taskId, next)).execution);
    } catch (e) {
      setValue(before);
      setError((e as Error).message);
    } finally {
      busy.current = false;
    }
  }

  return (
    <div className="exec-editor">
      <label>
        <span className="muted small">Run by</span>
        <select value={value.agent_profile ?? ''} onChange={(e) => void change({ agent_profile: (e.target.value || null) as AgentProfile | null })}>
          {RUN_BY.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {/* A session started by hand runs with its own settings. */}
      {value.agent_profile !== 'manual' && (
        <>
          <label>
            <span className="muted small">Model</span>
            <select value={value.model ?? ''} onChange={(e) => void change({ model: (e.target.value || null) as AgentModel | null })}>
              <option value="">Default</option>
              {AGENT_MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="muted small">Effort</span>
            <select value={value.effort_level ?? ''} onChange={(e) => void change({ effort_level: (e.target.value || null) as EffortLevel | null })}>
              <option value="">Default</option>
              {EFFORT_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <ExecutionInfo />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Whether another Claude looks at the finished build before the owner does, and which account. `usual`: the runner's settings. */
function ReviewEditor({ taskId, review, usual }: { taskId: number; review: ReviewChoice; usual: Reviewer | null }) {
  const [value, setValue] = useState(reviewValue(review));
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // As in PriorityEditor.
  useEffect(() => {
    if (!busy.current) setValue(reviewValue(review));
  }, [review.on, review.profile]);

  async function change(next: string) {
    if (busy.current) return;
    busy.current = true;
    const before = value;
    setValue(next);
    setError(null);
    try {
      setValue(reviewValue(await api.setReview(taskId, toReviewChoice(next))));
    } catch (e) {
      setValue(before);
      setError((e as Error).message);
    } finally {
      busy.current = false;
    }
  }

  return (
    <div className="exec-editor">
      <label>
        <span className="muted small">Review</span>
        <select value={value} onChange={(e) => void change(e.target.value)}>
          <option value="">{usual ? `Default (${usual.on ? 'on' : 'off'})` : 'Default'}</option>
          <option value="on">On</option>
          <option value="claude">On, by claude</option>
          <option value="claude2">On, by claude2</option>
          <option value="off">Off</option>
        </select>
      </label>
      <ReviewInfo />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Who builds the task, where there is a choice: Claude (the account is under Run by) or Antigravity. */
function BuilderEditor({ taskId, choice, choices }: { taskId: number; choice: BuilderChoice; choices: BuildChoices }) {
  const [value, setValue] = useState(choice);
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // As in PriorityEditor.
  useEffect(() => {
    if (!busy.current) setValue(choice);
  }, [choice.builder, choice.model]);

  async function change(next: BuilderChoice) {
    if (busy.current) return;
    busy.current = true;
    const before = value;
    setValue(next);
    setError(null);
    try {
      setValue((await api.setBuilder(taskId, next)).builder);
    } catch (e) {
      setValue(before);
      setError((e as Error).message);
    } finally {
      busy.current = false;
    }
  }

  return (
    <div className="exec-editor">
      <label>
        <span className="muted small">Built by</span>
        <select value={value.builder ?? ''} onChange={(e) => void change({ builder: (e.target.value || null) as Builder | null, model: null })}>
          {choices.who.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {choices.models && (
        <label>
          <span className="muted small">Its model</span>
          {/* Choosing a model is choosing Antigravity, also when the plan said so before. */}
          <select value={value.model ?? ''} onChange={(e) => void change({ builder: e.target.value ? 'antigravity' : value.builder, model: e.target.value || null })}>
            {choices.models.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <BuilderInfo />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** What the runner last said about the task when no agent is working on it: it gave up, or it waits. */
function RunNotice({ taskId, runtime, claudeCould }: { taskId: number; runtime: Runtime; /** It is Antigravity's step. */ claudeCould: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runner = runtime.host ? `The runner on ${runtime.host}` : 'The runner';

  async function act(what: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (runtime.state === 'gave_up') {
    return (
      <div className="callout run-gave-up">
        <p>
          <strong className="callout-who">Runner</strong>
          {runner} stopped trying this step after {runtime.attempts} {runtime.attempts === 1 ? 'attempt' : 'attempts'}.
          {runtime.detail ? ' The last error:' : ''}
        </p>
        {runtime.detail && <pre className="run-detail">{runtime.detail}</pre>}
        <div className="run-actions">
          <button type="button" className="button" disabled={busy} onClick={() => void act(() => api.retryRun(taskId))}>
            Try again
          </button>
          <RunnerInfo />
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }
  if (runtime.state !== 'running' && runtime.detail) {
    return (
      <div className="run-wait muted small">
        <p>
          {runner}: {runtime.detail}
        </p>
        {claudeCould && (
          <button type="button" className="button small" disabled={busy} onClick={() => void act(() => api.setBuilder(taskId, { builder: 'claude', model: null }))}>
            Let Claude build it
          </button>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    );
  }
  return null;
}

/** The exact text the runner starts an agent with for the task's next step, read when the block is opened. */
function RunnerPromptView({ taskId, stamp }: { taskId: number; stamp: string }) {
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState<RunnerPrompt | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Read again whenever the task changes while the block is open: the text follows the task's step.
  useEffect(() => {
    if (!open) return;
    let current = true;
    api.runnerPrompt(taskId).then(
      (p) => {
        if (!current) return;
        setPrompt(p);
        setError(null);
      },
      (e: Error) => current && setError(e.message),
    );
    return () => {
      current = false;
    };
  }, [open, taskId, stamp]);

  return (
    <details className="block claude-view" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>What the runner tells the agent</summary>
      {error ? (
        <p className="error">{error}</p>
      ) : !prompt ? (
        <p className="muted">Loading…</p>
      ) : prompt.text === null ? (
        <p className="muted">{prompt.reason}</p>
      ) : (
        <>
          <p className="muted small">
            The whole text the runner starts an agent with for this step. Everything else the agent reads comes from Plan desk's tools: see What
            Claude sees. <RunnerInfo />
          </p>
          <pre className="outbox-text">{prompt.text}</pre>
        </>
      )}
    </details>
  );
}

/** A hold stops the start of building, so it can be set until then. */
const HOLDABLE: Status[] = ['draft', 'planning', 'waiting_for_me', 'plan_accepted'];

/** "Not before" a day and "waits for" other tasks: Claude doesn't start building the task until then. */
function HoldEditor({ taskId, hold }: { taskId: number; hold: Hold | null }) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState('');
  const [waits, setWaits] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show() {
    setDay(hold?.not_before ?? '');
    setWaits(hold?.waits_for.map((w) => `#${w.id}`).join(', ') ?? '');
    setError(null);
    setOpen(true);
  }

  async function save(next: { not_before: string | null; waits_for: number[] }) {
    setBusy(true);
    setError(null);
    try {
      await api.setHold(taskId, next);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const ids = parseTaskNumbers(waits);
    if (!ids) setError('Write the task numbers like #6, #12.');
    else void save({ not_before: day || null, waits_for: ids });
  }

  return (
    <>
      <div className="hold-editor">
        {hold?.active ? <HoldTag hold={blockingOf(hold)} /> : hold ? <span className="muted small">The hold is over</span> : null}
        <span className="with-info">
          <button type="button" className="linkish small" aria-expanded={open} onClick={() => (open ? setOpen(false) : show())}>
            {hold ? 'Change hold' : 'Put on hold…'}
          </button>
          <HoldInfo />
        </span>
      </div>
      {open && (
        <form className="close-form hold-form" onSubmit={submit}>
          <div className="hold-fields">
            <label className="field">
              <span>Not before</span>
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
            </label>
            <label className="field">
              <span>Waits for tasks</span>
              <input
                type="text"
                value={waits}
                onChange={(e) => setWaits(e.target.value)}
                placeholder="#6, #12"
                autoCapitalize="none"
                autoCorrect="off"
                enterKeyHint="done"
              />
            </label>
          </div>
          <p className="muted small">Claude still plans the task. It starts building from that day, once those tasks are done.</p>
          <div className="draft-actions">
            <button type="submit" className="button primary" disabled={busy}>
              Save hold
            </button>
            {hold && (
              <button type="button" className="button" disabled={busy} onClick={() => void save({ not_before: null, waits_for: [] })}>
                Clear hold
              </button>
            )}
            <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}
    </>
  );
}

const HOLD_STATUS: Record<Status, string> = {
  draft: 'not started',
  planning: 'being planned',
  waiting_for_me: 'its plan waits for you',
  plan_accepted: 'plan accepted',
  in_progress: 'in progress',
  needs_review: 'in your review',
  done: 'done',
  closed: 'closed',
};

/** Under the meta row: the tasks this one waits for, with where each stands, and the tasks that wait for it. */
function HoldLines({ hold, blocks }: { hold: Hold | null; blocks: TaskDetail['blocks'] }) {
  const waits = hold?.waits_for ?? [];
  if (!waits.length && !blocks.length) return null;
  return (
    <div className="hold-lines muted small">
      {waits.length > 0 && (
        <p>
          Waits for{' '}
          {waits.map((w, i) => (
            <span key={w.id}>
              {i > 0 && ', '}
              <a href={href.task(w.id)} title={w.title}>
                #{w.id}
              </a>{' '}
              ({HOLD_STATUS[w.status]})
            </span>
          ))}
          .
        </p>
      )}
      {blocks.length > 0 && (
        <p>
          {blocks.map((b, i) => (
            <span key={b.id}>
              {i > 0 && ', '}
              <a href={href.task(b.id)} title={b.title}>
                #{b.id}
              </a>
            </span>
          ))}{' '}
          {blocks.length > 1 ? 'wait' : 'waits'} for this task.
        </p>
      )}
    </div>
  );
}

const RELATED_DIRECTION: Record<RelatedTask['direction'], string> = {
  mentions: 'mentioned here',
  mentioned_by: 'mentions this task',
  both: 'mentioned both ways',
};

/** Tasks this one mentions (#N) or that mention it. */
function RelatedTasks({ related }: { related: RelatedTask[] }) {
  if (!related.length) return null;
  return (
    <section className="block">
      <h2>Related tasks</h2>
      <ul className="related">
        {related.map((r) => (
          <li key={r.id}>
            <a href={href.task(r.id)}>
              #{r.id} {r.title}
            </a>
            <span className="related-meta">
              <PriorityTag priority={r.priority} />
              <StatusBadge status={r.status} released={!!r.released} testing={r.test_step_count > 0} checking={r.checking} />
              <span className="muted small">{RELATED_DIRECTION[r.direction]}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Claude may mark it done when it finishes", while the plan is accepted or being built. */
function AutoDoneToggle({ taskId, on }: { taskId: number; on: boolean }) {
  const [value, setValue] = useState(on);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(on), [on]);

  async function change(next: boolean) {
    setValue(next);
    setBusy(true);
    setError(null);
    try {
      await api.setAutoDone(taskId, next);
    } catch (e) {
      setValue(!next);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="with-info">
        <label className="check-allow">
          <input type="checkbox" checked={value} disabled={busy} onChange={(e) => change(e.target.checked)} />
          Claude may mark it done when it finishes
        </label>
        <AutoDoneInfo />
      </div>
      {error && <p className="error">{error}</p>}
    </>
  );
}

const TURN_LABEL: Record<Turn, string | null> = { you: 'Your turn', claude: 'With Claude', none: null };

/** Send to Claude or Hold back, Edit and Delete, for a task that is still a draft. */
function DraftActions({ detail: d }: { detail: TaskDetail }) {
  const { task } = d;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="draft-actions">
      {task.released ? (
        <button type="button" className="button" disabled={busy} onClick={() => run(() => api.release(task.id, false))}>
          Hold back
        </button>
      ) : (
        <button type="button" className="button primary" disabled={busy} onClick={() => run(() => api.release(task.id, true))}>
          Send to Claude
        </button>
      )}
      <a className="button" href={href.edit(task.id)}>
        Edit
      </a>
      <span className="with-info">
        <button
          type="button"
          className="button danger"
          disabled={busy}
          onClick={() => {
            if (!window.confirm('Delete this draft?')) return;
            void run(async () => {
              await api.deleteTask(task.id);
              go(href.project(d.project.name));
            });
          }}
        >
          Delete
        </button>
        <DraftInfo queued={!!task.released} byClaude={!!d.by_claude} />
      </span>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** "Won't do": closes any open task, with an optional reason Claude sees. */
function CloseTask({ taskId }: { taskId: number }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function close() {
    setBusy(true);
    try {
      await api.close(taskId, reason);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="linkish small close-link" onClick={() => setOpen(true)}>
        Close task…
      </button>
    );
  }
  return (
    <div className="close-form">
      <label className="field">
        <span>Why close it? (optional, Claude sees this)</span>
        <textarea value={reason} rows={2} onChange={(e) => setReason(e.target.value)} placeholder="Not needed anymore" autoFocus />
      </label>
      <p className="muted small">Claude stops working on a closed task. You can reopen it later.</p>
      <div className="draft-actions">
        <button type="button" className="button danger" disabled={busy} onClick={close}>
          Close task
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** For a done or closed task: "it broke again", or "I do want this". Says what will happen before it does. */
function ReopenTask({ taskId, status }: { taskId: number; status: 'done' | 'closed' }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reopen() {
    setBusy(true);
    setError(null);
    try {
      await api.reopen(taskId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="linkish small close-link reopen-link" onClick={() => setOpen(true)}>
        Reopen task…
      </button>
    );
  }
  return (
    <div className="close-form">
      <p>{reopenEffect(status)}</p>
      <div className="draft-actions">
        <button type="button" className="button" disabled={busy} onClick={reopen} autoFocus>
          Reopen task
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

export function TaskDetailPage({ id }: { id: number }) {
  const { data: d, error, reload } = useLoad(() => api.taskPage(id), [id], 'tasks', `task:${id}`);
  usePageTitle(d ? `#${d.task.id} ${d.task.title}` : null);
  if (!d) return error ? <LoadError error={error} retry={() => void reload()} /> : <p className="muted">Loading…</p>;
  return <TaskView d={d} refreshError={error} />;
}

/** The page of a loaded task. It stays mounted while a refresh fails, so nothing being typed is lost. */
function TaskView({ d, refreshError }: { d: TaskPage; refreshError: string | null }) {
  const { task } = d;
  const answers = useAnswerDrafts();
  const results = useResultDrafts();
  const comment = useCommentDraft(task.id, d.comments);
  const [selectedRev, setSelectedRev] = useState<number | null>(null);
  const [view, setView] = useState<ClaudeView | null>(null);
  // The plan block is open while the plan is being written or waits for you, and closed after.
  // Opening or closing it by hand holds until the status changes.
  const [planToggle, setPlanToggle] = useState<{ status: Status; open: boolean } | null>(null);
  const replyPanel = useRef<HTMLElement>(null);
  // The project's other tasks: how many are with Claude, and which one needs you next.
  const { data: siblings } = useLoad(() => api.tasks(d.project.name), [d.project.name], 'tasks', `tasks:${d.project.name}`);
  const projects = useContext(ProjectsContext);
  // While there are steps to test, they come right after the description: they are what the page asks of you.
  const testing = task.status === 'needs_review' && currentSteps(d).length > 0;
  const reply = useReply(d, {
    testing,
    // Everything still being typed, saved before a preview or a send so the text includes it.
    flush: async () => {
      await answers.flush();
      await results.flush();
      await comment.flush();
    },
  });

  const latest = d.revisions.at(-1);
  const rev: RevisionDetail | undefined = d.revisions.find((r) => r.number === selectedRev) ?? latest;
  // The revision before the shown one, to compare the plan's text with.
  const prevRev = rev && d.revisions.find((r) => r.number === rev.number - 1);
  const [compare, setCompare] = useState(false);
  const editable = rev?.state === 'open' && task.status === 'waiting_for_me';
  const reviewSummary = d.progress.filter((p) => p.kind === 'review_summary').at(-1);
  // While you review, and after: what Claude did comes right after the description, not under the plan.
  const summaryOnTop = task.status === 'needs_review' || task.status === 'done' ? reviewSummary : undefined;
  const who = turn(task, !!pendingCheck(d));
  const step = d.hand_ins.at(-1)?.next;
  const openStep = step === undefined || step === 'over' ? null : step;
  // The runner's controls show once a runner has served the project, or when the task already says who runs it.
  const runnerInfo = useProjectInfo(d.project.name)?.runner;
  const runnerKnown = !!runnerInfo;
  const executionSet = !!(d.execution.agent_profile || d.execution.model || d.execution.effort_level);
  const live = task.status !== 'done' && task.status !== 'closed';
  const choices = buildChoices(d, runnerInfo);
  // Until the project's tasks have loaded, this task is the one known to be with Claude.
  const withClaude = siblings ? siblings.filter(waitsForClaude).length : 1;
  const planOpen = planToggle?.status === task.status ? planToggle.open : task.status === 'planning' || task.status === 'waiting_for_me';
  // Questions of the plan that waits for you, without an answer yet (counting what is typed but not saved).
  const openQuestions =
    task.status === 'waiting_for_me' && latest
      ? latest.questions.filter((q) => !(answers.local[q.id] ?? q.answer?.text ?? '').trim())
      : [];
  /** Open questions Claude gave a recommendation for: one button can answer them all. */
  const recommended = openQuestions.filter((q) => q.recommendation?.trim());
  const canClose = task.status === 'draft' ? d.by_claude : task.status !== 'done' && task.status !== 'closed';
  const attached = useImageViewer(d.attachments.map((a) => ({ src: fileUrl(a.id), name: a.filename })));
  const working = task.status === 'planning' || task.status === 'plan_accepted' || task.status === 'in_progress';
  const commentBox = working
    ? {
        label: 'Message Claude',
        placeholder: 'Answer Claude, or tell it something while it works',
        addLabel: 'Add to message',
        footer: 'Only you can see it until you press Send to Claude.',
      }
    : task.status === 'waiting_for_me'
      ? { label: 'Comments on the plan', placeholder: 'A question for Claude, or what should change' }
      : task.status === 'needs_review'
        ? { label: testing ? 'Anything else for Claude' : 'What needs to change' }
        : null;
  const checklist = <TestChecklist detail={d} drafts={results} />;
  // Claude's notes on the task itself have their own block, near the top.
  const notes = taskNotes(d.progress);
  const progress = d.progress.filter((p) => p.id !== summaryOnTop?.id && p.kind !== 'task_note');
  // This page shows them, so they are seen: the mark on the task's row goes. Not while the tab is hidden.
  const unseen = unseenNote(d.progress, d.notes_seen_id);
  useEffect(() => {
    if (unseen === null) return;
    const see = () => {
      // A failed call leaves the mark; the next visit tries again.
      if (document.visibilityState === 'visible') void api.seeNotes(task.id, unseen).catch(() => {});
    };
    see();
    document.addEventListener('visibilitychange', see);
    return () => document.removeEventListener('visibilitychange', see);
  }, [task.id, unseen]);

  /** Shows the newest revision, opens the plan and puts the cursor in the question's answer box. */
  function goToQuestion(questionId: number) {
    setSelectedRev(null);
    setPlanToggle({ status: task.status, open: true });
    // After the render that opens the plan.
    requestAnimationFrame(() => {
      const box = document.getElementById(`answer-${questionId}`);
      reveal(box, 'center');
      box?.focus({ preventScroll: true });
    });
  }

  async function toggleView(open: boolean) {
    setView(open ? await api.claudeView(task.id) : null);
  }

  return (
    <div className="task-page">
      <div className="task-main">
        {refreshError && <RefreshNotice error={refreshError} />}
        <a className="back" href={href.project(d.project.name)}>
          {d.project.name}
        </a>
        <header className="task-head">
          <div className="task-tags">
            <KindTag kind={task.kind} />
            {d.by_claude && <ByClaudeTag />}
            <span className="muted">#{task.id}</span>
            <StatusBadge status={task.status} released={!!task.released} testing={testing} checking={!!pendingCheck(d)} part={openStep} />
            <RunTag runtime={d.runtime} />
          </div>
          <h1>{task.title}</h1>
          {/* What the task needs, and from whom: amber when it is your turn. */}
          <div className={`callout callout-${who}`}>
            <p>
              {TURN_LABEL[who] && <strong className="callout-who">{TURN_LABEL[who]}</strong>}
              {explain(d)}
            </p>
            {who === 'claude' && <ClaudePresence project={d.project.name} waiting={withClaude} />}
            {task.status === 'in_progress' && (openStep === 'verify' || openStep === 'review' || openStep === 'deliver') && <ShowNow taskId={task.id} />}
            {openQuestions.length > 0 && (
              <button type="button" className="linkish" onClick={() => goToQuestion(openQuestions[0].id)}>
                Go to the first open question ({openQuestions.length} left)
              </button>
            )}
          </div>
          {live && d.runtime && <RunNotice taskId={task.id} runtime={d.runtime} claudeCould={claudeCould(d)} />}
          <div className="task-meta">
            <TagEditor taskId={task.id} tags={d.tags} />
            <PriorityEditor taskId={task.id} priority={d.priority} />
            {live && (runnerKnown || executionSet) && <ExecutionEditor taskId={task.id} execution={d.execution} />}
            {live && choices && <BuilderEditor taskId={task.id} choice={d.builder} choices={choices} />}
            {live && d.reviewer && d.execution.agent_profile !== 'manual' && <ReviewEditor taskId={task.id} review={d.review} usual={runnerInfo?.review ?? null} />}
            {HOLDABLE.includes(task.status) && <HoldEditor taskId={task.id} hold={d.hold} />}
            {/* Closing Claude's draft (rather than deleting it) keeps it in Claude's list, so it isn't filed again. */}
            {canClose && <CloseTask taskId={task.id} />}
            {canReopen(task.status) && <ReopenTask key={task.status} taskId={task.id} status={task.status as 'done' | 'closed'} />}
          </div>
          {/* What it waits for matters until it starts; what waits for it, in any status. */}
          <HoldLines hold={HOLDABLE.includes(task.status) ? d.hold : null} blocks={d.blocks} />
          {(task.status === 'plan_accepted' || task.status === 'in_progress') && (
            <AutoDoneToggle taskId={task.id} on={!!d.auto_done} />
          )}
          {d.git && <GitLine git={d.git} />}
        </header>

        {task.status === 'draft' && <DraftActions detail={d} />}

        <section className="block">
          <h2>Description</h2>
          {task.body.trim() ? <Markdown>{task.body}</Markdown> : <p className="muted">No description.</p>}
          {d.attachments.length > 0 && (
            <ul className="images">
              {d.attachments.map((a, at) => (
                <li key={a.id}>
                  <a {...attached.link(at)}>
                    <img src={fileUrl(a.id)} alt={a.filename} />
                  </a>
                  <span className="small muted">{a.filename}</span>
                </li>
              ))}
            </ul>
          )}
          {attached.viewer}
          <SectionHelper taskId={task.id} section="description" />
        </section>

        {notes.length > 0 && (
          <section className="block claude-notes">
            <h2>Notes from Claude</h2>
            <ul className="progress">
              {notes.map((n) => (
                <li key={n.id}>
                  <span className="muted small">{when(n.created_at)}</span>
                  <Markdown>{n.text}</Markdown>
                </li>
              ))}
            </ul>
          </section>
        )}

        <ReviewWord detail={d} />

        {summaryOnTop && (
          <section className="block claude-did">
            <h2>What Claude did</h2>
            <p className="muted small">
              {when(summaryOnTop.created_at)}
              {summaryOnTop.created_at === d.auto_done?.used_at ? ', finished and marked done' : ', ready for review'}
            </p>
            <Markdown>{summaryOnTop.text}</Markdown>
            <SectionHelper taskId={task.id} section="progress" />
          </section>
        )}

        <RelatedTasks related={d.related} />

        {d.checks.length > 0 && (
          <section className="block">
            <h2>Claude checked your results</h2>
            <ul className="progress">
              {d.checks.map((c) => (
                <li key={c.message_id}>
                  <span className={c.ok ? 'check-verdict ok' : 'check-verdict problem'}>{c.ok ? '✓ Looks right' : '✗ Found a problem'}</span>{' '}
                  <span className="muted small">
                    {when(c.created_at)}
                    {c.marked_done ? '. It marked the task done.' : ''}
                  </span>
                  <Markdown>{c.note}</Markdown>
                </li>
              ))}
            </ul>
            <SectionHelper taskId={task.id} section="check" />
          </section>
        )}

        {testing && checklist}

        {rev && (
          <details
            className="block plan"
            open={planOpen}
            onToggle={(e) => {
              // Only the plan's own toggle, and only when it differs: setting `open` fires this too.
              if (e.target !== e.currentTarget) return;
              const open = e.currentTarget.open;
              if (open !== planOpen) setPlanToggle({ status: task.status, open });
            }}
          >
            <summary>
              <h2>Plan</h2>
              <span className="muted">
                {' · '}revision {rev.number}, {REV_STATE[rev.state]}
              </span>
            </summary>
            <div className="plan-head">
              <p className="muted small">Written {when(rev.created_at)}</p>
              <div className="plan-tools">
                {d.revisions.length > 1 && (
                  <div className="revs" role="tablist" aria-label="Plan revisions">
                    {d.revisions.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        role="tab"
                        aria-selected={r.id === rev.id}
                        className={r.id === rev.id ? 'chip on' : 'chip'}
                        onClick={() => setSelectedRev(r.number === latest?.number ? null : r.number)}
                      >
                        Revision {r.number}
                      </button>
                    ))}
                  </div>
                )}
                {prevRev && (
                  <button type="button" className={compare ? 'chip on' : 'chip'} aria-pressed={compare} onClick={() => setCompare(!compare)}>
                    Changes from revision {prevRev.number}
                  </button>
                )}
              </div>
            </div>
            {rev.changes && (
              <div className="changes">
                <h3>What changed</h3>
                <Markdown>{rev.changes}</Markdown>
              </div>
            )}
            {compare && prevRev ? (
              <PlanDiff before={prevRev.plan} after={rev.plan} from={prevRev.number} to={rev.number} />
            ) : (
              <Markdown>{rev.plan}</Markdown>
            )}
            {/* The helper reads the newest revision, so it is offered only there. Keyed by it,
                so a new revision closes a conversation about the old one. */}
            {rev.id === latest?.id && <SectionHelper key={latest.id} taskId={task.id} section="plan" />}

            {rev.questions.length > 0 && (
              <div className="questions">
                <h3>Questions from Claude</h3>
                {editable && recommended.length >= 2 && (
                  <span className="with-info">
                    <button
                      type="button"
                      className="button small"
                      onClick={() => recommended.forEach((q) => answers.change(q.id, q.recommendation!))}
                    >
                      {recommended.length === openQuestions.length
                        ? `Answer the ${recommended.length} open questions with Claude's recommendations`
                        : `Answer ${recommended.length} of the ${openQuestions.length} open questions with Claude's recommendations`}
                    </button>
                    <FillAnswersInfo />
                  </span>
                )}
                {rev.questions.map((q) => (
                  <QuestionCard
                    key={q.id}
                    taskId={task.id}
                    question={q}
                    editable={editable}
                    value={answers.local[q.id] ?? q.answer?.text ?? ''}
                    onChange={(t) => answers.change(q.id, t)}
                  />
                ))}
                {answers.error && <p className="error">{answers.error}</p>}
                {editable && <p className="muted small">Answers save as drafts while you type. Claude sees them only when you send your reply.</p>}
              </div>
            )}
          </details>
        )}

        <HandIns detail={d} />

        {progress.length > 0 && (
          <section className="block">
            <h2>Progress from Claude</h2>
            <ul className="progress">
              {progress.map((p) => (
                <li key={p.id} className={p.kind === 'review_summary' ? 'summary' : ''}>
                  <span className="muted small">
                    {when(p.created_at)}
                    {p.kind === 'review_summary'
                      ? p.created_at === d.auto_done?.used_at
                        ? ', finished and marked done'
                        : ', ready for review'
                      : ''}
                  </span>
                  <Markdown>{p.text}</Markdown>
                </li>
              ))}
            </ul>
            {!summaryOnTop && <SectionHelper taskId={task.id} section="progress" />}
          </section>
        )}

        {!testing && checklist}

        {(task.status !== 'draft' || !!task.released || d.by_claude) && (
          <details className="block claude-view" onToggle={(e) => toggleView((e.target as HTMLDetailsElement).open)}>
            <summary>What Claude sees</summary>
            {view ? (
              <>
                <p className="muted small">The full text Claude gets from get_task, plus the images below.</p>
                <pre className="outbox-text">{view.text}</pre>
              </>
            ) : (
              <p className="muted">Loading…</p>
            )}
          </details>
        )}

        {live && runnerKnown && (task.status !== 'draft' || !!task.released) && <RunnerPromptView taskId={task.id} stamp={`${task.updated_at} ${d.execution.agent_profile} ${d.runtime?.updated_at}`} />}
      </div>

      <aside className="task-side">
        <ReplyPanel
          ref={replyPanel}
          detail={d}
          testing={testing}
          typed={!!comment.text.trim()}
          hidden={comment.hidden}
          reply={reply}
          next={
            siblings
              ? { project: d.project.name, task: nextNeedsYou(siblings, task.id), elsewhere: elsewhereLine(d.project.name, projects) }
              : undefined
          }
        />
        {commentBox && <Comments draft={comment} comments={d.comments} images={d.reply_images} {...commentBox} />}
        {d.messages.length > 0 && (
          <section className="sent">
            <h2>Sent to Claude</h2>
            <ul>
              {[...d.messages].reverse().map((m) => (
                <li key={m.id}>
                  <details>
                    <summary>
                      <span>
                        {m.kind !== 'check' && m.kind !== 'check_done' && d.tests.some((t) => t.sent_message_id === m.id)
                          ? 'You sent test results'
                          : MSG_LABEL[m.kind]}
                      </span>
                      <span className="muted small">
                        {when(m.created_at)}. {m.delivered_at ? `Claude read it ${when(m.delivered_at)}.` : 'Not read yet.'}
                      </span>
                    </summary>
                    <pre className="outbox-text">{m.body}</pre>
                    <ImageStrip images={d.reply_images.filter((i) => i.sent_message_id === m.id)} editable={false} />
                  </details>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>
      <ReplyBar
        detail={d}
        testing={testing}
        reply={reply}
        openQuestions={openQuestions.length}
        onOpenQuestion={() => openQuestions[0] && goToQuestion(openQuestions[0].id)}
        onMessage={() => {
          const box = document.getElementById('comment-box');
          reveal(box, 'center');
          box?.focus({ preventScroll: true });
        }}
        panel={replyPanel}
      />
    </div>
  );
}
