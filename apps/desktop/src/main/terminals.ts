// Shells in a place's folder. They are the owner's own: what is typed there is typed by them.
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { spawn, type IPty } from 'node-pty';

/** What is kept of a terminal's output for the window to show again. */
const KEPT = 400_000;

export interface Terminals {
  open(key: string, cwd: string, columns: number, rows: number): number;
  of(key: string): number[];
  /** Of all that are open. */
  keys(): string[];
  output(id: number): string;
  type(id: number, text: string): void;
  size(id: number, columns: number, rows: number): void;
  close(id: number): void;
  /** The keys of those whose folder is not there any more. */
  gone(): string[];
  closeAll(): void;
}

/** The environment of a program that belongs to the owner, not to this app. */
export function ownersEnv(more: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined && !/^(ELECTRON_|CHROME_|NODE_OPTIONS$)/.test(name)) env[name] = value;
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: env.LANG ?? 'en_US.UTF-8', ...more };
}

export const ownersShell = (): string => [process.env.SHELL, userInfo().shell, '/bin/zsh'].find((s): s is string => !!s && existsSync(s))!;

const sane = (n: number, most: number) => Math.min(Math.max(Math.trunc(n) || 1, 2), most);

export function terminals(o: { onText: (id: number, text: string) => void; onEnd: (id: number) => void }): Terminals {
  const all = new Map<number, { key: string; cwd: string; pty: IPty; output: string }>();
  let last = 0;

  const close = (id: number) => {
    const t = all.get(id);
    if (!t) return;
    all.delete(id);
    o.onEnd(id);
    // Closing the terminal ends what runs in it, as closing a window of Terminal does.
    t.pty.kill();
  };

  return {
    open(key, cwd, columns, rows) {
      const id = ++last;
      const pty = spawn(ownersShell(), ['-l'], { name: 'xterm-256color', cwd, cols: sane(columns, 500), rows: sane(rows, 300), env: ownersEnv() });
      const terminal = { key, cwd, pty, output: '' };
      all.set(id, terminal);
      let waiting = '';
      pty.onData((text) => {
        terminal.output = (terminal.output + text).slice(-KEPT);
        // Together, so a flood of small pieces does not become a flood of messages.
        if (!waiting) setTimeout(() => {
          o.onText(id, waiting);
          waiting = '';
        }, 8);
        waiting += text;
      });
      pty.onExit(() => {
        if (all.delete(id)) o.onEnd(id);
      });
      return id;
    },
    of: (key) => [...all].filter(([, t]) => t.key === key).map(([id]) => id),
    keys: () => [...all.values()].map((t) => t.key),
    output: (id) => all.get(id)?.output ?? '',
    type: (id, text) => all.get(id)?.pty.write(text),
    size: (id, columns, rows) => all.get(id)?.pty.resize(sane(columns, 500), sane(rows, 300)),
    close,
    gone: () => [...all.values()].filter((t) => !existsSync(t.cwd)).map((t) => t.key),
    closeAll: () => [...all.keys()].forEach(close),
  };
}
