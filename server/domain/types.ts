export const STATUSES = [
  'draft',
  'planning',
  'waiting_for_me',
  'plan_accepted',
  'in_progress',
  'needs_review',
  'done',
  'closed',
] as const;
export type Status = (typeof STATUSES)[number];

export type Kind = 'issue' | 'feature';

/** Labels that say what a task asks of the user. A fixed set, so colors and filters stay consistent. */
export const TAGS = ['question', 'qa', 'bug', 'ops', 'manual'] as const;
export type Tag = (typeof TAGS)[number];
export const TAG_INFO: Record<Tag, { label: string; meaning: string }> = {
  question: { label: 'Question', meaning: 'Needs your decision' },
  qa: { label: 'QA', meaning: 'You test it' },
  bug: { label: 'Bug', meaning: 'Something is broken' },
  ops: { label: 'Ops', meaning: 'Servers, cloud, data, cleanup' },
  manual: { label: 'Manual', meaning: 'Only you can do it' },
};
/** How soon the task matters. Claude takes higher priority first within each stage of its work. */
export const PRIORITIES = ['high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
/** Who runs a task: one of the runner's Claude profiles, or the user themselves in a terminal (`manual`). */
export const AGENT_PROFILES = ['claude', 'claude2', 'manual'] as const;
export type AgentProfile = (typeof AGENT_PROFILES)[number];
export const AGENT_MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export type AgentModel = (typeof AGENT_MODELS)[number];
/** What the Claude CLI accepts for --effort. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
/** What the user picked for a task. Null means the runner's default. */
export interface ExecutionConfig {
  agent_profile: AgentProfile | null;
  model: AgentModel | null;
  effort_level: EffortLevel | null;
}
/** A run's state as the runner reports it. `waiting`: for another task's pull request to be merged. */
export const RUNTIME_STATES = ['running', 'stopped', 'waiting', 'gave_up'] as const;
export type RuntimeState = (typeof RUNTIME_STATES)[number];
/** How a project's finished work is handed in: a pull request, or commits left on the task's branch. */
export const DELIVERIES = ['pr', 'branch'] as const;
export type Delivery = (typeof DELIVERIES)[number];
/** What a handed-in build waits for: see hand_ins in db.ts. */
export const NEXT_STEPS = ['verify', 'review', 'fix', 'finish', 'deliver', 'over'] as const;
export type NextStep = (typeof NEXT_STEPS)[number];
/** A task that an agent in a chat closes because the owner asked it to. */
export interface ToClose {
  id: number;
  /** false: it is not needed any more. */
  finished: boolean;
  why: string;
}
/** What came of that. */
export interface ClosedTask {
  id: number;
  /** '' when the agent may not see it, or there is none. */
  title: string;
  project: string;
  why: string;
  /** null: it was not closed; `refused` says why, to the owner. */
  status: 'done' | 'closed' | null;
  refused: string | null;
  /** Tasks on hold until this one is done, which it will not be: it is closed. */
  waiting: number[];
}
export const CLOSE_MAX = 50;

/** Something the reviewer sent a build back for. */
export interface ReviewProblem {
  file: string;
  /** Null: of the whole file. */
  line: number | null;
  what: string;
  fix: string;
}
export interface Review {
  verdict: 'passed' | 'sent_back';
  /** For the owner. */
  note: string;
  problems: ReviewProblem[];
  profile: string;
  model: AgentModel | null;
  effort: EffortLevel | null;
  created_at: string;
}
/** Who reviews finished builds, and finishes what was sent back twice; null for the runner's default. */
export interface Reviewer {
  on: boolean;
  profile: string | null;
  model: AgentModel | null;
  effort: EffortLevel | null;
}
/** What the owner said about one task's review; null: as the settings say. */
export interface ReviewChoice {
  on: boolean | null;
  profile: AgentProfile | null;
}
/** Who can build: Claude, under the account that runs the task, or Antigravity, where the owner has it on. */
export const BUILDERS = ['claude', 'antigravity'] as const;
export type Builder = (typeof BUILDERS)[number];
/** What the owner said about who builds one task; null: as the plan says. `model` is Antigravity's. */
export interface BuilderChoice {
  builder: Builder | null;
  model: string | null;
}
/** Who builds a task, and who says so. */
export interface Builds {
  by: Builder;
  model: string | null;
  because: 'owner' | 'plan' | 'default';
  /** The owner chose Antigravity, and the project's runner does not have it on. */
  off: boolean;
}
export type HandInMark = 'reviewed' | 'not_reviewed' | 'not_independent';
/** A build that an agent of a runner handed in, and how far it got. */
export interface HandIn {
  id: number;
  task_id: number;
  /** In its task, from 1. */
  number: number;
  /** The accepted plan it was built from. */
  revision_id: number;
  next: NextStep;
  /** As the runner delivered the project's work when it was handed in; null when it did not serve the project. */
  deliver: Delivery | null;
  /** The orchestrator finished it, after the builder could not. */
  by_orchestrator: boolean;
  /** The profile that built it, and its session. */
  builder: string | null;
  session_id: string | null;
  summary: string;
  test_steps: TestStepInput[];
  branch: string | null;
  /** The commit the runner checked. */
  commit_sha: string | null;
  /** The commit it is held against: where it left the default branch. The same as `commit_sha`: it changed nothing. */
  base_sha: string | null;
  /** `none`: the project has no test command. Null until the runner looked. */
  tests: 'passed' | 'none' | null;
  /** Why the runner refused it, or could not bring it up to date. */
  refusal: string | null;
  /** What it was sent back for is a conflict with the default branch. */
  conflict: boolean;
  /** Why the builder gave up: what it handed over is unfinished. */
  stuck: string | null;
  /** What the reviewer said; null when there was no review. */
  review: Review | null;
  mark: HandInMark | null;
  mark_reason: string | null;
  /** Brought up to date with the default branch after it was checked; the tests passed again. */
  rebased: boolean;
  /** Why the owner has it without its being pushed, or without a pull request. */
  undelivered: string | null;
  created_at: string;
  verified_at: string | null;
  ended_at: string | null;
}
/** What a runner says became of the step a hand-in waited for. */
export type HandInResult =
  | { result: 'verified'; commit: string; base: string | null; branch: string; tests: 'passed' | 'none' }
  /** `commit`, here and below: what the runner itself made of the checked commit meanwhile. It is as good as that one. */
  | { result: 'refused'; reason: string; commit?: string }
  /** It could not be brought up to date with the default branch. */
  | { result: 'conflict'; reason: string; commit?: string }
  /** `pr_url` null: it has no commit that the default branch lacks, so there is nothing to push. */
  | { result: 'delivered'; pr_url: string | null; commit: string; rebased: boolean; tests: 'passed' | 'none' }
  | { result: 'reviewed'; commit: string; ok: boolean; note: string; problems: ReviewProblem[]; profile: string; model: AgentModel | null; effort: EffortLevel | null }
  /** Commits came to the branch since it was checked: they go the whole way too. */
  | { result: 'changed' }
  /** There is no verdict to be had. */
  | { result: 'unreviewed'; reason: string }
  | { result: 'undelivered'; reason: string; commit?: string };
/** What a runner last reported about a task. */
export interface Runtime {
  runner_id: string;
  /** The runner's host name, '' when the runner is no longer known. */
  host: string;
  execution_location: string;
  agent_profile: string | null;
  session_id: string | null;
  cloud_session_url: string | null;
  /** `running` reads as `stopped` when the runner is not connected. */
  state: RuntimeState;
  /** The step the run is for (see RunnerItem.key). */
  item_key: string | null;
  /** How often that step was tried. */
  attempts: number;
  /** In words, why the task is not moving: the last error, or what it waits for. */
  detail: string;
  started_at: string | null;
  updated_at: string;
}
/** A runner as it last described itself. */
export interface RunnerInfo {
  id: string;
  host: string;
  version: string;
  projects: { name: string; deliver: Delivery }[];
  drivers: { name: string; ok: boolean; detail: string }[];
  max_active_tasks: number;
  /** Runs going on right now. */
  running: number;
  paused: boolean;
  /** What it does besides starting agents: `deliver` (it checks, pushes and opens the pull request). */
  can: string[];
  /** Its settings for the review; null when it cannot review. */
  review: Reviewer | null;
  /** The owner lets Antigravity build, with these models (`model`: the one it takes by itself). Null: it is off. */
  antigravity: { model: string | null; models: string[] } | null;
  last_seen_at: string;
  /** It said hello in the last 90 seconds and did not say it is stopping. */
  connected: boolean;
}
export type RevisionState = 'open' | 'accepted' | 'changes_requested' | 'superseded';
/**
 * `note`: a message while Claude plans or builds; it doesn't change the status.
 * `check` / `check_done`: the user asks Claude to check their test results without reopening the task;
 * with `check_done` Claude may mark it done if everything looks right.
 */
export type MessageKind = 'revise' | 'accept' | 'review_changes' | 'note' | 'check' | 'check_done';
export const CHECK_KINDS: readonly MessageKind[] = ['check', 'check_done'];
/**
 * `note`: a progress note while Claude builds. `review_summary`: what it did, when it hands the work over.
 * `task_note`: a note on the task itself, in any status (add_note); it changes nothing else.
 */
export type ProgressKind = 'note' | 'review_summary' | 'task_note';

export interface Project {
  id: number;
  name: string;
  created_at: string;
}

export interface Task {
  id: number;
  project_id: number;
  kind: Kind;
  title: string;
  body: string;
  status: Status;
  released: number;
  created_at: string;
  updated_at: string;
}

export interface Attachment {
  id: number;
  task_id: number;
  filename: string;
  stored_name: string;
  mime: string;
  size: number;
  created_at: string;
}

export interface Revision {
  id: number;
  task_id: number;
  number: number;
  plan: string;
  changes: string | null;
  state: RevisionState;
  created_at: string;
}

export interface Question {
  id: number;
  revision_id: number;
  idx: number;
  text: string;
  options: string[];
  recommendation: string | null;
}

export interface Answer {
  question_id: number;
  text: string;
  updated_at: string;
  sent_message_id: number | null;
}

export const TEST_OUTCOMES = ['pass', 'fail', 'skip'] as const;
export type TestOutcome = (typeof TEST_OUTCOMES)[number];

/** One step of a checklist Claude gives the user. A round is the steps given with one hand-off. */
export interface TestStep {
  id: number;
  task_id: number;
  round: number;
  idx: number;
  action: string;
  expected: string;
  created_at: string;
  /** Set when the user sent the round's results; the whole round is frozen from then on. */
  sent_message_id: number | null;
}

/** The user's draft result for a step. Claude sees it only in the message that sends it. */
export interface TestResult {
  step_id: number;
  outcome: TestOutcome | null;
  note: string;
  updated_at: string;
}

export interface TestStepInput {
  action: string;
  expected: string;
}

/** A screenshot the user adds to a test step or a comment. */
export interface ReplyImage {
  id: number;
  task_id: number;
  step_id: number | null;
  comment_id: number | null;
  filename: string;
  stored_name: string;
  mime: string;
  size: number;
  created_at: string;
  sent_message_id: number | null;
}

export interface Comment {
  id: number;
  task_id: number;
  body: string;
  created_at: string;
  sent_message_id: number | null;
}

export interface Message {
  id: number;
  task_id: number;
  revision_id: number | null;
  kind: MessageKind;
  body: string;
  created_at: string;
  delivered_at: string | null;
}

/** Claude's answer to a check request (finish_check). */
export interface CheckAnswer {
  message_id: number;
  task_id: number;
  /** 1: everything looks right; 0: Claude found a problem. */
  ok: number;
  note: string;
  /** 1 when Claude marked the task done (the user allowed it). */
  marked_done: number;
  created_at: string;
}

export interface Progress {
  id: number;
  task_id: number;
  kind: ProgressKind;
  text: string;
  created_at: string;
}

export const GIT_FIELDS = ['branch', 'worktree_path', 'pr_url', 'commit_sha'] as const;
export type GitField = (typeof GIT_FIELDS)[number];

/** Where Claude does the work, as it last reported it. Any field may be missing. */
export interface GitContext {
  branch: string | null;
  worktree_path: string | null;
  pr_url: string | null;
  commit_sha: string | null;
  updated_at: string;
}

/** Fields Claude may pass to start_implementation, report_progress and submit_for_review. */
export type GitInput = Partial<Record<GitField, string>>;

export interface QuestionWithAnswer extends Question {
  answer: Answer | null;
}

export interface RevisionDetail extends Revision {
  /** Who the plan suggests to build it. */
  build_with: { builder: Builder; why: string } | null;
  questions: QuestionWithAnswer[];
}

export interface TaskDetail {
  task: Task;
  project: Project;
  attachments: Attachment[];
  revisions: RevisionDetail[];
  comments: Comment[];
  messages: Message[];
  progress: Progress[];
  /** The newest of Claude's notes on the task (progress id) that the user has seen; 0 when none. */
  notes_seen_id: number;
  git: GitContext | null;
  /** Claude filed this task with create_task. */
  by_claude: boolean;
  tags: Tag[];
  /** Set when the user closed the task ("won't do"). */
  closed: { reason: string; closed_at: string } | null;
  /** The last time the user reopened the task, and whether it was done or closed then. */
  reopened: { from: 'done' | 'closed'; reopened_at: string } | null;
  /** Every test round, oldest first, with the user's result for each step. */
  tests: (TestStep & { result: TestResult | null })[];
  /** Screenshots on test steps and comments, sent or not. */
  reply_images: ReplyImage[];
  /** Claude's answers to the user's check requests, oldest first. */
  checks: CheckAnswer[];
  /** Ids of check requests (messages) that a reopening dropped: nothing waits for Claude there. */
  dropped_checks: number[];
  priority: Priority;
  /** Who runs the task, with which model and effort; each null for the runner's default. */
  execution: ExecutionConfig;
  /** What the owner said about this task's review. */
  review: ReviewChoice;
  /** Who reviews it, by that and the runner's settings; null when no runner that can review serves the project. */
  reviewer: Reviewer | null;
  /** What the owner said about who builds it, and who does by that. */
  builder: BuilderChoice;
  builds: Builds;
  /** What a runner last reported about the task; null when no runner ever ran it. */
  runtime: Runtime | null;
  /** Set when the user lets Claude mark the task done when it finishes; used_at once Claude did. */
  auto_done: { set_at: string; used_at: string | null } | null;
  /** What keeps Claude from starting to build the task, if anything was set. */
  hold: Hold | null;
  /** The builds a runner's agents handed in, oldest first. */
  hand_ins: HandIn[];
  /** Tasks that haven't started and wait for this one to be done. */
  blocks: { id: number; title: string; status: Status }[];
}

/** A hold: Claude may not start building the task before a day, or before other tasks are done. */
export interface Hold {
  /** The first day building may start, as `YYYY-MM-DD` (the day begins at 00:00 UTC), or null. */
  not_before: string | null;
  /** That day hasn't come yet. */
  too_early: boolean;
  /** The tasks that must be done first. `blocking`: not done yet; a closed one keeps blocking. */
  waits_for: { id: number; title: string; status: Status; blocking: boolean }[];
  /** It stops the start of building now: the task hasn't started, and it is too early or a task it waits for blocks. */
  active: boolean;
}

/** `mentions`: this task mentions it; `mentioned_by`: it mentions this task. */
export interface RelatedTask {
  id: number;
  title: string;
  kind: Kind;
  status: Status;
  released: number;
  priority: Priority;
  /** As in the task list: steps waiting for the user's test, and Claude checking their results. */
  test_step_count: number;
  checking: boolean;
  direction: 'mentions' | 'mentioned_by' | 'both';
}

/** The task page's data: the detail plus its related tasks, which cost a scan of the project. */
export type TaskPage = TaskDetail & { related: RelatedTask[] };

export interface ActionItem {
  task_id: number;
  title: string;
  kind: Kind;
  tags: Tag[];
  priority: Priority;
  status: Status;
  next_step: string;
  /** What keeps Claude from starting to build it now, in words; null when nothing does. */
  hold: string | null;
}

export interface ClaudeView {
  text: string;
  /** In inline order; `label` names each one, since the order differs from the text. */
  images: { filename: string; mime: string; path: string; label: string }[];
}

export interface QuestionInput {
  text: string;
  options?: string[];
  recommendation?: string;
}

/** One step of one task that a runner should start an agent for. */
export interface RunnerItem extends ActionItem {
  project: string;
  /**
   * Names the step: `claim`, `plan:<revisions>`, `msg:<newest unread message id>`,
   * `start:<accepted revision id>`, `build:<accepted revision id>`, `check:<message id>`; and for a
   * build that was handed in, `verify`, `fix`, `finish` and `deliver`, each with `:<hand-in id>`.
   * The step is done when the task no longer has an item with this key.
   */
  key: string;
  execution: { agent_profile: AgentProfile | 'antigravity' | null; model: string | null; effort_level: EffortLevel | null };
  runtime: Runtime | null;
  deliver: Delivery;
  git: GitContext | null;
  /** The pull requests of the tasks this one waits for: a build starts only once they are merged. */
  waits_for_prs: { task_id: number; pr_url: string }[];
  /** Those of them whose work is not delivered: it is on this Mac only. */
  undelivered_waits: number[];
  /** `runner`: the agent commits and hands in, and the runner does the rest. */
  hands_in: 'runner' | 'agent';
  /** The hand-in that the step is about; null for any other step. */
  hand_in: HandIn | null;
  /** The whole prompt for the agent. The runner passes it unchanged. */
  prompt: string;
}
