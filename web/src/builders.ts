// Who builds a task, as the pages say it: Claude, or Antigravity where a runner has it on.
import type { Builder, RunnerInfo, TaskDetail } from '../../server/domain/types.ts';

const ANTIGRAVITY = 'antigravity';

/** A profile, or an account, by the name that people know it by. */
export const nameOf = (profile: string | null | undefined): string => (profile === ANTIGRAVITY ? 'Antigravity' : profile || 'Claude');

const builderName = (by: Builder | null): string => (by === ANTIGRAVITY ? 'Antigravity' : 'Claude');

/** The one that builds it. What the owner does by hand is done with Claude, as far as Plan desk can say. */
export const builderOf = (d: Pick<TaskDetail, 'builds' | 'execution'>): string => builderName(d.execution.agent_profile === 'manual' ? null : d.builds.by);

export interface BuildChoices {
  /** Each value with its words. */
  who: ['' | 'claude' | 'antigravity', string][];
  /** Antigravity's models; null when it is not the one. */
  models: [string, string][] | null;
}

/** What can be chosen for "Built by". Null: there is nothing to choose. */
export function buildChoices(d: Pick<TaskDetail, 'builds' | 'builder' | 'execution' | 'revisions'>, runner: Pick<RunnerInfo, 'antigravity'> | null | undefined): BuildChoices | null {
  const has = runner?.antigravity ?? null;
  if (d.execution.agent_profile === 'manual' || (!has && d.builder.builder === null)) return null;
  const plan = (has && d.revisions.findLast((r) => r.state === 'open' || r.state === 'accepted')?.build_with?.builder) || null;
  const chosen = d.builder.model;
  const models = [...(has?.models ?? []), ...(chosen && !has?.models.includes(chosen) ? [chosen] : [])];
  return {
    who: [
      ['', `As the plan says (${builderName(plan)})`],
      ['claude', 'Claude'],
      ['antigravity', has ? 'Antigravity' : 'Antigravity (off on your Mac)'],
    ],
    models: d.builds.by === ANTIGRAVITY ? [['', has?.model ? `Default (${has.model})` : 'Default'], ...models.map((m): [string, string] => [m, m])] : null,
  };
}

/** Whom the plan suggests, and why: for the moment in which the owner accepts it. Null when it says nothing, or nothing can come of it. */
export function suggestion(d: Pick<TaskDetail, 'task' | 'builds' | 'execution' | 'revisions'>, runner: Pick<RunnerInfo, 'antigravity'> | null | undefined): { title: string; why: string } | null {
  const says = d.revisions.at(-1)?.build_with;
  if (!says || !runner?.antigravity || d.task.status !== 'waiting_for_me' || d.execution.agent_profile === 'manual') return null;
  const [does, other] = [builderName(d.builds.by), builderName(says.builder)];
  return { title: `${does} will build this${does === other ? '' : `. The plan suggests ${other}`}`, why: says.why };
}

/** Antigravity's step waits for something, and the owner may not want to: Claude could do it. */
export function claudeCould(d: Pick<TaskDetail, 'task' | 'builds' | 'execution' | 'runtime' | 'hand_ins'>): boolean {
  if (d.builds.by !== ANTIGRAVITY || d.execution.agent_profile === 'manual') return false;
  if (d.task.status !== 'plan_accepted' && d.task.status !== 'in_progress') return false;
  const next = d.hand_ins.at(-1)?.next ?? 'over';
  if (next !== 'over' && next !== 'fix') return false;
  return d.builds.off || (d.runtime !== null && d.runtime.state !== 'running' && d.runtime.detail !== '');
}
