import { presence } from '../presence.ts';
import { useProjectInfo } from '../projects.ts';
import { runnerLine } from '../runnerLine.ts';

/**
 * Who is working on the project: a runner that serves it, and whether Claude is calling (connected,
 * quiet for a while, or not calling while tasks wait for it). Shows nothing until the projects have
 * loaded, or when there is nothing to say.
 */
export function ClaudePresence({ project, waiting }: { project: string; waiting: number }) {
  const info = useProjectInfo(project);
  if (!info) return null;
  const runner = runnerLine(info.runner);
  const claude = presence(info.claude_last_call_at ?? null, waiting);
  // With a runner connected nobody has to run /pm:work: the runner starts the agents itself.
  const line = info.runner?.connected && claude?.tone === 'warn' ? null : claude;
  if (!runner && !line) return null;
  return (
    <>
      {runner && <p className={`presence presence-${runner.tone}`}>{runner.text}</p>}
      {line && <p className={`presence presence-${line.tone}`}>{line.text}</p>}
    </>
  );
}
