// The projects, as the app shell loads them, for the pages under it.
import { createContext, useContext } from 'react';
import type { ProjectInfo } from './api.ts';

/** Null until the first load. Re-read every minute, so a time shown from it (Claude's last call) stays current. */
export const ProjectsContext = createContext<ProjectInfo[] | null>(null);

export function useProjectInfo(name: string): ProjectInfo | null {
  return useContext(ProjectsContext)?.find((p) => p.name === name) ?? null;
}
