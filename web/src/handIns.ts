// What the task page says of the builds an agent handed in: who built, who reviewed, what was sent back.
import { builderOf, nameOf } from './builders.ts';
import type { AgentModel, AgentProfile, HandIn, ReviewChoice, ReviewProblem, TaskDetail } from '../../server/domain/types.ts';

type Of = Pick<TaskDetail, 'task' | 'hand_ins' | 'runtime' | 'reviewer' | 'builds' | 'execution'>;

export interface Row {
  key: string;
  what: string;
  /** The account, and the model when it is known. */
  who: string;
  said: string;
  /** back: it was sent back. you: something for the owner to know. now: it goes on. */
  tone: 'ok' | 'back' | 'you' | 'now';
  at: string | null;
  /** The reason, or the reviewer's note. */
  text: string;
  problems: ReviewProblem[];
  /** It can be tried once more. */
  again?: true;
}

const named = (profile: string | null | undefined, model: AgentModel | null | undefined): string => [nameOf(profile), model].filter(Boolean).join(', ');
const count = (n: number) => `${n} ${n === 1 ? 'problem' : 'problems'}`;
const NO_RUNNER = 'waits for the runner on your Mac';
const TESTS = { passed: 'tests passed', none: 'no tests to run' };

/** The builds from one plan each, oldest first. */
export function rounds(handIns: HandIn[]): HandIn[][] {
  const all: HandIn[][] = [];
  for (const h of handIns) {
    if (all.at(-1)?.[0].revision_id === h.revision_id) all.at(-1)!.push(h);
    else all.push([h]);
  }
  return all;
}

/** A line for each thing that happened to the builds, and one for what happens now. `connected`: the runner that does it is there. */
export function timelineOf(d: Of, connected = true): Row[] {
  const rows: Row[] = [];
  const add = (row: Partial<Row> & Pick<Row, 'key' | 'what'>) => rows.push({ who: '', said: '', tone: 'ok', at: null, text: '', problems: [], ...row });
  let reviews = 0;
  let sentBack = false;
  let revision: number | null = null;
  for (const h of d.hand_ins) {
    if (h.revision_id !== revision) [reviews, sentBack, revision] = [0, false, h.revision_id];
    const last = h === d.hand_ins.at(-1);
    const refused = h.refusal !== null && h.commit_sha === null;
    add({
      key: `build:${h.id}`,
      what: h.by_orchestrator ? 'Finished by' : sentBack ? 'Fixed by' : 'Built by',
      who: named(h.builder, null),
      said: h.stuck !== null ? 'could not finish it' : refused ? 'sent back by the runner' : h.next === 'verify' ? (connected ? 'being checked' : NO_RUNNER) : h.tests ? TESTS[h.tests] : 'not checked',
      tone: refused || h.stuck !== null ? 'back' : h.next === 'verify' ? 'now' : 'ok',
      at: h.created_at,
      text: h.stuck ?? (refused ? h.refusal! : ''),
    });
    if (h.review) {
      const ok = h.review.verdict === 'passed';
      const since = ok && h.rebased ? `, brought up to date since${h.tests === 'passed' ? ', tests passed again' : ''}` : '';
      add({
        key: `review:${h.id}`,
        what: `Review ${++reviews}`,
        who: named(h.review.profile, h.review.model),
        said: ok ? `passed${since}` : `sent back: ${count(h.review.problems.length)}`,
        tone: ok ? 'ok' : 'back',
        at: h.review.created_at,
        text: h.review.note,
        problems: h.review.problems,
      });
    }
    if (h.refusal !== null && !refused) add({ key: `runner:${h.id}`, what: 'Runner', said: 'could not bring it up to date', tone: 'back', text: h.refusal });
    sentBack = h.review?.verdict === 'sent_back' || h.refusal !== null;

    if (last && h.next !== 'over' && h.next !== 'verify') {
      if (h.next === 'deliver') add({ key: 'now', what: 'On its way to GitHub', said: connected ? '' : NO_RUNNER, tone: 'now' });
      else {
        const run = connected && d.runtime?.item_key === `${h.next}:${h.id}` ? d.runtime : null;
        const running = run?.state === 'running';
        const model = h.next === 'fix' ? null : d.reviewer?.model;
        // It puts right what it built, unless the owner gave it to Claude, or git has to be used for it.
        const fixer = h.builder !== 'antigravity' ? h.builder : d.builds.by === 'antigravity' && !h.conflict ? h.builder : null;
        const profile = running ? run.agent_profile : h.next === 'fix' ? fixer : d.reviewer?.profile;
        add({
          key: 'now',
          what: h.next === 'review' ? `Review ${reviews + 1}` : h.next === 'fix' ? 'Being fixed by' : 'Being finished by',
          who: named(profile, model),
          said: !connected ? NO_RUNNER : running ? 'now' : run?.detail ? 'waits' : 'waits its turn',
          tone: 'now',
          at: running ? run.started_at : null,
          text: running ? '' : (run?.detail ?? ''),
        });
      }
    }
    if (h.mark === 'not_reviewed') add({ key: `mark:${h.id}`, what: 'Not reviewed', tone: 'you', text: h.mark_reason ?? '' });
    if (h.mark === 'not_independent' && h.next === 'over') add({ key: `mark:${h.id}`, what: 'Not independently checked', said: 'Claude finished this itself', tone: 'you' });
    if (h.undelivered !== null && h.next === 'over') add({ key: `push:${h.id}`, what: 'Not on GitHub', tone: 'you', text: h.undelivered, ...(last && { again: true as const }) });
    if (last && h.next === 'over' && d.task.status === 'needs_review') add({ key: 'ready', what: 'Ready for you to test', at: h.ended_at });
  }
  return rows;
}

/** What became of the builds from plans before this one. There is nothing to do about them any more. */
export const earlierOf = (d: Of, connected = true): Row[] =>
  timelineOf({ ...d, hand_ins: rounds(d.hand_ins).slice(0, -1).flat() }, connected)
    .filter((row) => row.key !== 'ready')
    .map(({ again: _, ...row }) => row);

export interface Word {
  title: string;
  tone: 'ok' | 'you';
  text: string;
  /** What was left when the reviewer last looked. */
  problems: ReviewProblem[];
}

/** What stands above the test steps: did somebody else than the builder look at it? Null when there is nothing to say. */
export function reviewWord(d: Pick<TaskDetail, 'task' | 'hand_ins'>): Word | null {
  const round = rounds(d.hand_ins).at(-1);
  const h = round?.at(-1);
  if (!h || (d.task.status !== 'needs_review' && d.task.status !== 'done')) return null;
  if (h.mark === 'reviewed') return { title: `Reviewed by ${named(h.review?.profile, h.review?.model)}`, tone: 'ok', text: h.review?.note ?? '', problems: [] };
  if (h.mark === 'not_reviewed') return { title: 'Not reviewed', tone: 'you', text: h.mark_reason ?? '', problems: [] };
  if (h.mark !== 'not_independent') return null;
  const problems = round!.findLast((x) => x.review?.verdict === 'sent_back')?.review?.problems ?? [];
  return {
    title: 'Not independently checked: Claude finished this itself',
    tone: 'you',
    text: problems.length ? `The last review found ${count(problems.length)}. Claude fixed what it could, and nobody else looked at it since.` : 'The builder could not finish it, and nobody else looked at it since.',
    problems,
  };
}

/** What happens to a finished build that the owner does not have yet. Null while it is being built. */
export function partText(d: Pick<TaskDetail, 'task' | 'hand_ins' | 'builds' | 'execution'>): string | null {
  const h = d.hand_ins.at(-1);
  if (d.task.status !== 'in_progress') return null;
  if (!h || h.next === 'over') return builderOf(d) === 'Claude' ? null : `${builderOf(d)} is building the accepted plan.`;
  const by = h.review?.verdict === 'sent_back' ? 'The review' : 'The runner';
  switch (h.next) {
    case 'verify':
      return 'The build is finished. The runner checks it: is everything committed, do the tests pass?';
    case 'review':
      return 'The build is finished. Claude reviews it before it comes to you.';
    case 'fix':
      return `${by} sent the build back. It is being fixed.`;
    case 'finish':
      return `${h.stuck === null ? `${by} sent the build back again` : `${nameOf(h.builder)} could not finish it`}. Claude finishes it itself.`;
    case 'deliver':
      return 'The build is finished. The runner puts it on GitHub, then it is yours to test.';
  }
}

/** The review of one task as one list: '' as the settings say, on, off, or an account that does it. */
export function toReviewChoice(value: string): ReviewChoice {
  if (value === '') return { on: null, profile: null };
  if (value === 'on' || value === 'off') return { on: value === 'on', profile: null };
  return { on: true, profile: value as AgentProfile };
}
export const reviewValue = (c: ReviewChoice): string => (c.on === false ? 'off' : (c.profile ?? (c.on ? 'on' : '')));
