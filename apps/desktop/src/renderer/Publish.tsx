// A project that is on this Mac only gets a private repository on GitHub. Before that the owner sees
// what goes out, and what stays.
import { useCallback, useEffect, useState } from 'react';
import type { PublishLook } from '../shared/bridge.ts';
import { attempt, desk, lookAtRunner, tell, useDesk } from './desk.ts';
import { Trouble, useGitHub } from './github.tsx';
import { Dialog } from './parts.tsx';

const FILES = 8;

/** Nothing for a project that has a remote already. */
export function PublishButton({ project }: { project: string }) {
  const [alone, setAlone] = useState(false);
  const [open, setOpen] = useState(false);
  const look = useCallback(() => void desk.delivery({ project }).then((d) => setAlone(d === 'merge'), () => setAlone(false)), [project]);
  useEffect(look, [look]);
  useDesk((e) => e.type === 'state' && look());
  if (!alone && !open) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Publish to GitHub…
      </button>
      {open && (
        <PublishDialog
          project={project}
          onClose={() => {
            setOpen(false);
            look();
          }}
        />
      )}
    </>
  );
}

function PublishDialog({ project, onClose }: { project: string; onClose: () => void }) {
  const { now, again } = useGitHub({});
  const [found, setFound] = useState<PublishLook | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [pulls, setPulls] = useState(true);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = !!now?.account.ok;
  const look = useCallback(() => desk.publishLook(project).then(setFound, (e: Error) => (setFound(null), setWrong(e.message))), [project]);
  useEffect(() => {
    if (ready) void look();
  }, [ready, look]);
  useEffect(() => void attempt(async () => setPulls((await desk.settings()).config.repos[project]?.deliver !== 'branch')), [project]);

  // The repository of an earlier try is the one to push to.
  const whose = found?.created?.split('/')[0] ?? owner ?? found?.owners[0] ?? '';
  async function publish() {
    setBusy(true);
    setWrong(null);
    try {
      const { name } = await desk.publish(project, { owner: whose, branch: found!.branch, head: found!.head });
      tell(`${project} is on GitHub, as the private repository ${name}.`);
      lookAtRunner();
      onClose();
    } catch (e) {
      setWrong((e as Error).message);
      // What the dialog says is what there is now.
      await look();
      setBusy(false);
    }
  }
  const secrets = found?.secrets ?? [];
  return (
    <Dialog label={`Publish ${project}`} onClose={() => busy || onClose()}>
      <h2>Publish {project} to GitHub?</h2>
      {now && !now.account.ok && <Trouble account={now.account} again={again} />}
      {(!now || (ready && !found && !wrong)) && <p className="muted">Looking at what there is…</p>}
      {found && (
        <>
          <div className="row wrap">
            <span>{found.created ? 'Goes on with the private repository' : 'Creates the private repository'}</span>
            <span className="row">
              {found.created || found.owners.length < 2 ? (
                <span className="mono">{whose}</span>
              ) : (
                <select aria-label="Owner" value={whose} disabled={busy} onChange={(e) => setOwner(e.target.value)}>
                  {found.owners.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              )}
              <span className="mono">/&nbsp;{found.created?.split('/')[1] ?? project}</span>
            </span>
          </div>
          <p>
            It pushes the branch {found.branch} to it, with {found.commits} {found.commits === 1 ? 'commit' : 'commits'}.
            {found.uncommitted > 0 && ` ${found.uncommitted} ${found.uncommitted === 1 ? 'file is' : 'files are'} not committed and ${found.uncommitted === 1 ? 'stays' : 'stay'} on this Mac only.`}
          </p>
          {pulls && <p>From then on, agents hand in their work here as pull requests.</p>}
          {secrets.length > 0 && (
            <div className="wrong">
              <p>By their names, these files have secrets in them. They go out too, also those that were deleted since:</p>
              <ul className="mono">
                {secrets.slice(0, FILES).map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              {secrets.length > FILES && <p>And {secrets.length - FILES} more.</p>}
            </div>
          )}
        </>
      )}
      {wrong && (
        <p className="wrong" role="alert">
          {wrong}
        </p>
      )}
      <div className="row end">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Go back
        </button>
        <button type="button" className="btn ink" disabled={!ready || !found || busy} onClick={() => void publish()}>
          {busy ? 'Publishing…' : found?.created ? 'Try again' : secrets.length ? 'Publish anyway' : 'Publish'}
        </button>
      </div>
    </Dialog>
  );
}
