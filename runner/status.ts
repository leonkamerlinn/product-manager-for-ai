// The runner's state in one file, for the menu bar app and for `status`. Rewritten whole at least
// every 30 seconds; a file older than 90 seconds means the runner is not running.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeskState } from './desks.ts';

export const STATUS_FRESH_MS = 90_000;

export interface RunnerStatus {
  version: 1;
  /** The runner's process id. */
  pid: number;
  runner_id: string;
  host: string;
  runner_version: string;
  /** Plan desk's address. */
  server: string;
  updated_at: string;
  connection: 'connected' | 'reconnecting' | 'sign_in_needed';
  /** In words, why it is not connected; '' when it is. */
  connection_detail: string;
  paused: boolean;
  max_active_tasks: number;
  running: {
    task_id: number;
    title: string;
    project: string;
    profile: string;
    /** The step's key, as in the queue. */
    step: string;
    attempt: number;
    started_at: string;
    /** The agent's process id; 0 before it started. */
    pid: number;
  }[];
  /** Steps in the queue that are not running. */
  waiting: number;
  /** Why each of those did not start. */
  skipped: { task_id: number; reason: string }[];
  /** Also Antigravity, while it is on; it alone has `models`. */
  profiles: { name: string; ok: boolean; detail: string; limited_until: string | null; models?: string[]; /** Whether its agents reach the owner's tasks; absent while that is not known. */ desk?: DeskState }[];
  /** What is wrong with the config file, when the runner goes on with the last good one. */
  config_error: string | null;
  last_problem: { at: string; message: string } | null;
}

export const statusPath = (home: string) => join(home, 'status.json');

/** Replaces the file by a rename, so a reader never sees half of it. */
export function writeStatus(home: string, status: RunnerStatus): void {
  mkdirSync(home, { recursive: true });
  const tmp = join(home, `.status.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(status, null, 2) + '\n');
  renameSync(tmp, statusPath(home));
}

/** The status as last written; null when there is none or it cannot be read. */
export function readStatus(home: string): RunnerStatus | null {
  try {
    const status = JSON.parse(readFileSync(statusPath(home), 'utf8')) as RunnerStatus;
    return status && typeof status === 'object' && status.version === 1 ? status : null;
  } catch {
    return null;
  }
}

/** On a clean stop: no file means "not running" at once. */
export function clearStatus(home: string): void {
  rmSync(statusPath(home), { force: true });
}

export function isFresh(status: RunnerStatus | null, now: number): boolean {
  return status !== null && now - Date.parse(status.updated_at) < STATUS_FRESH_MS;
}
