// What the buttons and tick boxes do, in one place: each of these is the text behind an info icon.
import { Info, InfoItem } from './Info.tsx';
import { switchHelp, type Channel } from '../push.ts';
import type { DraftState } from '../draftState.ts';

/** What sending a task to Claude starts. The fear to answer: Claude does not start changing code. */
const SENT = 'Claude can pick the task up. It writes a plan and waits for your answer: it builds nothing until you accept the plan.';

/** The Reply panel's buttons. `stage`: a plan waits for you, Claude is working, or work waits for your review. */
export function ReplyInfo({ stage, testing }: { stage: 'plan' | 'working' | 'review'; testing: boolean }) {
  if (stage === 'plan') {
    return (
      <Info about="Accept plan and Request changes">
        <InfoItem name="Accept plan">Claude starts building this plan. It needs an answer to every question first.</InfoItem>
        <InfoItem name="Request changes">
          Claude gets your comments and answers and writes a new revision of the plan. It builds nothing until you accept one.
        </InfoItem>
      </Info>
    );
  }
  if (stage === 'working') {
    return (
      <Info about="Send to Claude">
        Your message goes to Claude, which reads it at its next step. The task keeps its status and Claude carries on working.
      </Info>
    );
  }
  return (
    <Info about={`Mark done, Ask Claude to check and ${testing ? 'Send results to Claude' : 'Request changes'}`}>
      <InfoItem name="Mark done">The task is finished. Nothing is sent to Claude.</InfoItem>
      <InfoItem name="Ask Claude to check">
        {testing
          ? "Sends your results to Claude without sending the task back. Claude answers on this page: Looks right, or Found a problem. Mark every step first; if a step doesn't work, use Send results to Claude instead."
          : 'Sends your comment to Claude without sending the task back. Claude answers on this page: Looks right, or Found a problem.'}
      </InfoItem>
      <InfoItem name={testing ? 'Send results to Claude' : 'Request changes'}>
        The task goes back to Claude with your {testing ? 'results' : 'comments'}. It plans what to change, and you accept that plan as usual.
      </InfoItem>
    </Info>
  );
}

export function AutoDoneInfo() {
  return (
    <Info about="Claude may mark it done when it finishes">
      Without this, finished work comes back to you and you mark it done. With it, Claude marks the task done itself when it finishes. The task
      still comes back to you if Claude gives you test steps, or if a message you wrote to Claude is still unsent.
    </Info>
  );
}

export function CheckDoneInfo() {
  return (
    <Info about="Claude may mark it done if everything looks right">
      With this, Claude marks the task done if it finds nothing wrong. If it finds a problem, the task stays with you and Claude says what it
      found. Without it, you mark the task done yourself after reading Claude's answer.
    </Info>
  );
}

/** A draft's own buttons on its page. `queued`: already sent, and Claude hasn't started on it. */
export function DraftInfo({ queued, byClaude }: { queued: boolean; byClaude: boolean }) {
  return (
    <Info about={`${queued ? 'Hold back' : 'Send to Claude'} and Delete`}>
      {queued ? (
        <InfoItem name="Hold back">Takes the task out of Claude's queue, back to your drafts. Claude leaves it alone until you send it again.</InfoItem>
      ) : (
        <InfoItem name="Send to Claude">{SENT}</InfoItem>
      )}
      <InfoItem name="Delete">
        {byClaude
          ? "Removes the draft and its screenshots. Claude may file the same task again: to drop it for good, use Close task instead. Claude still sees a closed task, so it doesn't file it twice."
          : 'Removes the draft and its screenshots for good.'}
      </InfoItem>
    </Info>
  );
}

export function PriorityInfo() {
  return (
    <Info about="Priority">
      Claude takes higher priority first within each step of its work. Among queued tasks the High ones are planned first; an accepted plan still
      comes before a queued task. The list and the board sort by priority too.
    </Info>
  );
}

export function ExecutionInfo() {
  return (
    <Info about="Run by, Model and Effort">
      <InfoItem name="Run by">
        A runner on your Mac starts Claude for this task by itself. Runner's default leaves the choice of account to the runner; claude and
        claude2 are the Claude accounts on that Mac. Me by hand keeps the runner away from this task: you run /pm:work in a terminal.
      </InfoItem>
      <InfoItem name="Model and Effort">What the runner starts Claude with for this task. Default leaves both to that account's own settings.</InfoItem>
    </Info>
  );
}

export function BuilderInfo() {
  return (
    <Info about="Built by">
      Who writes the code once you accept the plan. Antigravity can only change files in the task's folder: its commands have no network, it has no tool servers and
      no Git, and the runner commits its work and runs the tests. Plans, reviews and your messages about a plan stay with Claude. What Antigravity
      cannot finish, Claude finishes. At its usage limit it waits, unless you give the task to Claude.
    </Info>
  );
}

export function ReviewInfo() {
  return (
    <Info about="Review">
      When the build is finished and the tests pass, another Claude reads it before you hear of it. What it finds goes back to the builder. After
      the second time, Claude finishes the work itself, and you see that nobody else checked it. The account, the model and the default are in the
      Mac app's Settings, under Senior Orchestrator. Off: finished work comes to you right away.
    </Info>
  );
}

export function RunnerInfo() {
  return (
    <Info about="The runner">
      A program on your Mac. For each step that waits for Claude it starts an agent in a folder of its own for the task, with the text shown
      here. It accepts no plan, answers no question and merges nothing: finished work comes to you as a pull request.
    </Info>
  );
}

export function HoldInfo() {
  return (
    <Info about="Hold">
      Keeps Claude from starting to build this task before a day, or before other tasks are done. Claude still writes the plan, and you still
      review it. The hold ends by itself on that day (it begins at 00:00 UTC) once every task it waits for is done. A closed task is never
      done: take it out of the hold, or reopen it. Claude can set a hold too, when you ask or when the plan says the task must wait.
    </Info>
  );
}

export function FillAnswersInfo() {
  return (
    <Info about="Answer with Claude's recommendations">
      Puts Claude's recommendation in the answer box of every open question that has one. Nothing is sent: you can change each answer before
      you reply.
    </Info>
  );
}

/** The two save buttons of the task form. `draft`: what the task being written or edited is to Claude. */
export function SaveInfo({ draft }: { draft: DraftState }) {
  return (
    <Info about="Save and send to Claude, and Save as draft">
      <InfoItem name="Save and send to Claude">
        {draft === 'queued' ? "Saves your changes. The task is already in Claude's queue." : SENT}
      </InfoItem>
      <InfoItem name="Save as draft">
        {draft === 'queued'
          ? "Saves your changes too. The task stays in Claude's queue: to take it out, use Hold back on its page."
          : draft === 'claude'
            ? "Claude filed this draft and can read your changes. It won't work on it until you send it."
            : 'Only you see it. You send it to Claude later, from its page or from the list.'}
      </InfoItem>
    </Info>
  );
}

export function AddAnotherInfo() {
  return (
    <Info about="Add another after saving">
      After a save the form stays open and says what it saved. The kind, priority and tags stay as they are for the next task.
    </Info>
  );
}

/** The Add button of the one-line box on the list. */
export function CaptureInfo() {
  return (
    <Info about="Add">Saves the title as a draft, and you stay on this list. Claude doesn't see a draft until you send it.</Info>
  );
}

/** `above`: on the board the button stands under the icon, so the explanation opens above it. */
export function SendAllInfo({ above = false }: { above?: boolean }) {
  return (
    <Info about="Send all to Claude" above={above}>
      Sends every draft listed here to Claude. With a search or a filter on, that is only the drafts you see. Claude plans each one and waits
      for your answer.
    </Info>
  );
}

export function NotifyInfo({ available }: { available: Channel }) {
  return <Info about="Notify me">{switchHelp(available)}. Each browser has its own switch.</Info>;
}
