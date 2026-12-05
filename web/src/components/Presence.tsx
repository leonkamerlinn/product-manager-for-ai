import { presence } from '../presence.ts';
import { useProjectInfo } from '../projects.ts';

/**
 * Whether Claude is working on the project: connected, quiet for a while, or not calling while
 * tasks wait for it. Shows nothing until the projects have loaded, or when there is nothing to say.
 */
export function ClaudePresence({ project, waiting }: { project: string; waiting: number }) {
  const info = useProjectInfo(project);
  if (!info) return null;
  const line = presence(info.claude_last_call_at ?? null, waiting);
  if (!line) return null;
  return <p className={`presence presence-${line.tone}`}>{line.text}</p>;
}
