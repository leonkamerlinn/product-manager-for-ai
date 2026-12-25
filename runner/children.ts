// The agents the runner has running, on record in <home>/children.json. A runner that dies without
// a word (a crash, a kill, a power cut that the agents survived by seconds) leaves them running
// with nobody to tell Plan desk how they end; the next start stops them, and their sessions are
// resumed by new runs.
//
// A process id alone does not name a process: the system gives it to another program later. Each
// entry also holds when its process started, and only a process with the same id and the same
// start is stopped.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Child {
  pid: number;
  /** When the process started, as `ps` prints it. */
  started: string;
  /** The task it works on; in the chats' record, the chat. */
  task_id: number;
}

/** The record of the chats' agents: apart from the tasks', as each is written whole. */
export const CHAT_CHILDREN = 'chat-children.json';
const TASK_CHILDREN = 'children.json';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** When a process started, in the words of `ps`; null when there is no such process (or no `ps`). */
export function startOf(pid: number): Promise<string | null> {
  return new Promise((done) => {
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 5000, env: { ...process.env, LC_ALL: 'C' } }, (error, stdout) => {
      const said = stdout?.trim();
      done(error || !said ? null : said);
    });
  });
}

export function readChildren(home: string, record = TASK_CHILDREN): Child[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, record), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c): c is Child => Number.isInteger(c?.pid) && c.pid > 1 && typeof c.started === 'string' && typeof c.task_id === 'number');
  } catch {
    return [];
  }
}

export function writeChildren(home: string, children: Child[], record = TASK_CHILDREN): void {
  mkdirSync(home, { recursive: true });
  const tmp = join(home, `.${record}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(children) + '\n');
  renameSync(tmp, join(home, record));
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** An agent is started as the head of its own process group: the signal goes to it and what it started. */
export function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(-pid, name);
  } catch {
    try {
      process.kill(pid, name);
    } catch {
      // gone
    }
  }
}

/** Stops the agents on record that still run, and clears the record. Gives the tasks whose agents were stopped. */
export async function stopLeftovers(home: string, waitMs = 5000, record = TASK_CHILDREN): Promise<number[]> {
  const stopped: Child[] = [];
  for (const child of readChildren(home, record)) {
    if (child.pid === process.pid || (await startOf(child.pid)) !== child.started) continue;
    signal(child.pid, 'SIGTERM');
    stopped.push(child);
  }
  const end = Date.now() + waitMs;
  while (stopped.some((c) => alive(c.pid)) && Date.now() < end) await sleep(100);
  for (const child of stopped) if (alive(child.pid)) signal(child.pid, 'SIGKILL');
  writeChildren(home, [], record);
  return stopped.map((c) => c.task_id);
}
