// The line under the code: which branch and which worktree it is. It opens the list of both.
import { useEffect } from 'react';
import type { Place, Where } from '../shared/bridge.ts';
import { Branches } from './Branches.tsx';
import { Icon } from './parts.tsx';
import { branching } from './view.ts';
import { nameOf } from './where.ts';

const commits = (n: number) => `${n} ${n === 1 ? 'commit' : 'commits'}`;

export function BranchBar({ asked, place, where, uncommitted }: { /** What the page is about: a chat may not have its worktree yet. */ asked: Place; place: Place; where: Where; uncommitted: number }) {
  const open = branching.use();
  const { branch, head, ahead, behind } = where;
  // It belongs to the folder it was opened in.
  useEffect(() => () => branching.set(false), []);
  const git = branch !== null || head !== null;
  const name = nameOf(place);
  const at = branch ?? (head ? `No branch, at ${head}` : 'No git here');
  const far = [behind && `${behind} behind`, ahead && `${ahead} ahead`].filter(Boolean).join(', ');
  const whole = [branch ? `On branch ${branch}, in ${place.chat === undefined && place.task === undefined && place.tree === undefined ? 'your own folder' : name}.` : `${at}.`, far && `${[behind && `${commits(behind)} behind`, ahead && `${commits(ahead)} ahead`].filter(Boolean).join(', ')} of the branch it follows, as of the last fetch.`].filter(Boolean).join(' ');
  return (
    <>
      <button type="button" className="where" disabled={!git} title={whole} aria-label={`${whole} Branches and worktrees`} aria-haspopup="dialog" aria-expanded={open} onClick={() => branching.set(true)}>
        <Icon name="branch" />
        <span className={branch ? 'mono cut' : 'cut'}>{at}</span>
        {far && <span className="muted far">{far}</span>}
        <span className="grow" />
        <span className="muted cut folder">{name}</span>
        {git && <Icon name="up" />}
      </button>
      {open && git && <Branches asked={asked} place={place} branch={branch} uncommitted={uncommitted} onClose={() => branching.set(false)} />}
    </>
  );
}
