// What the page knows of GitHub, asked through the owner's `gh`.
import { useCallback, useEffect, useState } from 'react';
import type { Account, Repository } from '../shared/bridge.ts';
import { desk } from './desk.ts';

export interface OnGitHub {
  account: Account;
  repositories?: Repository[];
}

/** Under way. The same project is often shown in two places at once: that is one question. */
const asked = new Map<string, Promise<OnGitHub>>();
/** What it said the last time: shown until the new answer is there. */
const last = new Map<string, OnGitHub>();

interface What {
  repositories?: boolean;
  find?: string;
}
const keyOf = (what: What) => JSON.stringify(what);
const whatOf = (find: string | null): What => (find === null ? { repositories: true } : { find });

function ask(what: What, anew: boolean): Promise<OnGitHub> {
  const key = keyOf(what);
  const was = asked.get(key);
  if (was && !anew) return was;
  const answer = desk.gitHub(what).catch((e: Error): OnGitHub => ({ account: { ok: false, why: 'unreachable', said: e.message } }));
  asked.set(key, answer);
  void answer.then((a) => {
    if (asked.get(key) === answer) asked.delete(key);
    if (a.account.ok) last.set(key, a);
    else last.delete(key);
  });
  return answer;
}

/** Null while it asks. `find`: the repositories that a name may mean; without it, all of them. */
export function useGitHub(find: string | null): { now: OnGitHub | null; again: () => void } {
  const [found, setFound] = useState<{ find: string | null; now: OnGitHub } | null>(null);
  const load = useCallback(
    (anew: boolean) => {
      let gone = false;
      void ask(whatOf(find), anew).then((now) => !gone && setFound({ find, now }));
      return () => void (gone = true);
    },
    [find],
  );
  useEffect(() => load(false), [load]);
  return {
    now: found && found.find === find ? found.now : (last.get(keyOf(whatOf(find))) ?? null),
    again: () => {
      last.delete(keyOf(whatOf(find)));
      setFound(null);
      load(true);
    },
  };
}

/** What is in the way of GitHub, and how the owner gets it out of the way. */
export function Trouble({ account, again }: { account: Extract<Account, { ok: false }>; again: () => void }) {
  const command = { missing: 'brew install gh', 'signed-out': 'gh auth login', unreachable: null }[account.why];
  return (
    <div className="note trouble">
      <p>{command ? account.said : `GitHub could not be reached: ${account.said}`}</p>
      {command && (
        <p>
          In a terminal: <code>{command}</code>
        </p>
      )}
      <button type="button" className="btn" onClick={again}>
        Check again
      </button>
    </div>
  );
}

export const seen = (r: Repository) => (r.private ? 'private' : 'public');
