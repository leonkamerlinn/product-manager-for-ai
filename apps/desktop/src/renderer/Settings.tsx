// The runner's settings, and this app's. What is changed here waits for Save, as one change.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AGENT_MODELS, EFFORT_LEVELS, type AgentModel, type EffortLevel } from '../../../../server/domain/types.ts';
import type { Settings as Read } from '../shared/bridge.ts';
import { Head } from './ChatPane.tsx';
import { attempt, desk, lookAtRunner, runner, tell, useDesk } from './desk.ts';
import { Trouble, useGitHub } from './github.tsx';
import { clock, Dialog, Empty } from './parts.tsx';
import { PublishButton } from './Publish.tsx';
import { to } from './route.ts';
import { patchOf } from './settingsDraft.ts';

type Config = Read['config'];
type Driver = Config['drivers'][string];
type Repo = Config['repos'][string];

const MODES: Record<string, string> = {
  auto: 'Decides by itself what is safe',
  acceptEdits: 'Edits files, asks for the rest',
  manual: 'Asks before each step',
  dontAsk: 'Refuses what is not allowed yet',
  plan: 'Only reads',
  bypassPermissions: 'Allows everything (set in the file)',
};

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {children}
    </label>
  );
}

const Text = ({ value, onChange, hint, mono }: { value: string | undefined; onChange: (v: string | undefined) => void; hint?: string; mono?: boolean }) => (
  <input type="text" className={mono ? 'mono' : undefined} value={value ?? ''} placeholder={hint} spellCheck={false} onChange={(e) => onChange(e.target.value || undefined)} />
);

export function Settings() {
  const view = runner.use();
  const [read, setRead] = useState<Read | null>(null);
  const [draft, setDraft] = useState<Config | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [atLogin, setAtLogin] = useState<boolean | null>(null);
  const [about, setAbout] = useState<{ server: string; home: string; version: string; canCommand: boolean } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  // An answer that comes after something was typed or saved is older than what is on screen.
  const typed = useRef(false);
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    return desk.settings().then(
      (s) => {
        if (mine !== latest.current || typed.current) return;
        setRead(s);
        setDraft(structuredClone(s.config));
        setWrong(null);
      },
      (e: Error) => setWrong(e.message),
    );
  }, []);
  const extras = useCallback(() => {
    void desk.startsAtLogin().then(setAtLogin, () => {});
    void desk.about().then(setAbout, () => {});
  }, []);
  useEffect(() => {
    void load();
    extras();
  }, [load, extras]);
  const patch = read && draft ? patchOf(read.config, draft) : null;
  typed.current = patch !== null;
  useDesk((e) => {
    // The menu bar changes some of them too. What is typed here stays.
    if ((e.type === 'state' || e.type === 'link') && !patch && !busy) void load();
  });

  /** A command of the runner's: one at a time, and it says what it did. */
  async function command(saying: string, what: () => Promise<string | null | void>) {
    setBusy(saying);
    const said = await attempt(what);
    setBusy(null);
    if (said) tell(said);
    extras();
    lookAtRunner();
    if (said !== undefined && !patch) await load();
  }

  if (!read || !draft)
    return (
      <>
        <Head title="Settings" />
        {wrong && (
          <Empty title="The settings could not be read">
            <p>{wrong}</p>
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          </Empty>
        )}
      </>
    );

  const driver = (name: string, change: Partial<Driver>) => setDraft({ ...draft, drivers: { ...draft.drivers, [name]: { ...draft.drivers[name], ...change } } });
  const repo = (name: string, change: Partial<Repo>) => setDraft({ ...draft, repos: { ...draft.repos, [name]: { ...draft.repos[name], ...change } } });
  const senior = (change: Partial<Config['orchestrator']>) => setDraft({ ...draft, orchestrator: { ...draft.orchestrator, ...change } });
  const antigravity = (change: Partial<Config['antigravity']>) => setDraft({ ...draft, antigravity: { ...draft.antigravity, ...change } });
  const agy = view?.status?.profiles.find((p) => p.name === 'antigravity');
  const agyModels = [...new Set([...(agy?.models ?? []), ...(draft.antigravity?.model ? [draft.antigravity.model] : [])])];
  const counts = [...new Set([1, 2, 3, 4, 5, 6, 7, 8, read.config.max_active_tasks])].sort((a, b) => a - b);
  const can = !!about?.canCommand && !busy;
  const running = view?.status?.running.length ?? 0;
  const connection = !view?.status ? 'It is not running.' : view.status.connection === 'connected' ? 'It is connected.' : view.status.connection === 'reconnecting' ? 'It is reconnecting.' : 'It needs you to sign in.';

  return (
    <>
      <Head title="Settings">
        Kept in <span className="mono">{read.file}</span>
      </Head>
      <div className="scroll">
        <div className="col settings">
          {view?.status?.config_error && <div className="note wrong">The settings file is wrong, so the last good one is in use: {view.status.config_error}</div>}
          <section>
            <h2>The runner on this Mac</h2>
            <p className="muted">
              It runs the agents, also while this window is closed. {connection}
              {view?.link === 'old' && ' It is older than this app, so chats and settings from here do not reach it.'}
            </p>
            <div className="row wrap">
              {(view?.link === 'old' || !view?.status) && (
                <button type="button" className="btn ink" disabled={!can} onClick={() => (running ? setRestarting(true) : void command('Starting the runner', () => desk.setStartsAtLogin(true)))}>
                  {view?.status ? 'Restart the runner' : 'Start the runner'}
                </button>
              )}
              <button type="button" className={view?.status?.connection === 'sign_in_needed' ? 'btn ink' : 'btn'} disabled={!can} onClick={() => void command('Signing the runner in. Finish it in the browser that opens', () => desk.signInRunner())}>
                Sign the runner in…
              </button>
            </div>
            <label className="opt">
              <input type="checkbox" checked={atLogin ?? false} disabled={atLogin === null || !can} onChange={(e) => void command(e.target.checked ? 'Starting the runner' : 'Stopping the runner', () => desk.setStartsAtLogin(e.target.checked))} />
              <span>
                Start at login<small>Off also stops it now. Agents then do nothing until you start it again.</small>
              </span>
            </label>
            <label className="opt">
              <input type="checkbox" checked={draft.paused} onChange={(e) => setDraft({ ...draft, paused: e.target.checked })} />
              <span>
                Paused<small>It starts no task. Chats still work.</small>
              </span>
            </label>
            <Field label="Tasks at once" hint="Each one holds hundreds of megabytes of memory">
              <select value={draft.max_active_tasks} onChange={(e) => setDraft({ ...draft, max_active_tasks: Number(e.target.value) })}>
                {counts.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="Longest run, in minutes" hint="A task's agent that takes longer is stopped">
              <input type="number" min={1} value={Number.isNaN(draft.run_timeout_minutes) ? '' : draft.run_timeout_minutes} onChange={(e) => setDraft({ ...draft, run_timeout_minutes: e.target.valueAsNumber })} />
            </Field>
            <Field label="Usual account" hint="For chats and tasks where you choose none">
              <select value={draft.default_profile} onChange={(e) => setDraft({ ...draft, default_profile: e.target.value })}>
                {Object.keys(draft.drivers).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="Plan desk's address">
              <Text mono value={draft.server} onChange={(v) => setDraft({ ...draft, server: v ?? '' })} />
            </Field>
          </section>

          <section>
            <h2>Accounts</h2>
            {Object.entries(draft.drivers).map(([name, d]) => {
              const now = view?.status?.profiles.find((p) => p.name === name);
              const limit = now?.limited_until && Date.parse(now.limited_until) > Date.now() ? `, at its usage limit until ${clock(now.limited_until)}` : '';
              const seen = [...new Set([...(read.servers_seen[name] ?? []), ...(d.mcp_servers ?? [])])].filter((s) => s !== d.mcp_server).sort();
              const modes = read.permission_modes.filter((m) => m !== 'bypassPermissions' || read.config.drivers[name]?.permission_mode === m);
              const tools = d.mcp_servers === undefined ? 'all' : d.mcp_servers.length || some.has(name) ? 'some' : 'none';
              return (
                <div key={name} className="group">
                  <h3>
                    {name} <small>{now ? (now.ok ? `${now.detail}${limit}` : `Not usable: ${now.detail}`) : ''}</small>
                  </h3>
                  <Field label="What it may do" hint={MODES[d.permission_mode]}>
                    <select value={d.permission_mode} onChange={(e) => driver(name, { permission_mode: e.target.value as Driver['permission_mode'] })}>
                      {modes.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Tool servers" hint="Fewer start faster and cost less">
                    <select
                      value={tools}
                      onChange={(e) => {
                        some.delete(name);
                        if (e.target.value === 'some') some.add(name);
                        driver(name, { mcp_servers: e.target.value === 'all' ? undefined : [] });
                      }}
                    >
                      <option value="all">All of the account's</option>
                      <option value="none">Plan desk only</option>
                      <option value="some">Plan desk and…</option>
                    </select>
                  </Field>
                  {tools === 'some' && (
                    <div className="ticks">
                      {!seen.length && <p className="muted">Run a task with this account once to see its tool servers, or add one by its name.</p>}
                      {seen.map((s) => (
                        <label key={s}>
                          <input type="checkbox" checked={d.mcp_servers?.includes(s) ?? false} onChange={(e) => driver(name, { mcp_servers: e.target.checked ? [...(d.mcp_servers ?? []), s] : d.mcp_servers?.filter((x) => x !== s) })} />
                          {s}
                        </label>
                      ))}
                      <AddServer onAdd={(s) => !d.mcp_servers?.includes(s) && driver(name, { mcp_servers: [...(d.mcp_servers ?? []), s] })} />
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          {/* A runner from before it has no such settings. */}
          {draft.orchestrator && (
            <section>
              <h2>Senior Orchestrator</h2>
              <p className="muted">Another Claude than the one that built it. It reads finished work, and what the builder cannot put right in two tries it finishes itself.</p>
              <label className="opt">
                <input type="checkbox" checked={draft.orchestrator.review} onChange={(e) => senior({ review: e.target.checked })} />
                <span>
                  Review finished work before I see it<small>You can choose otherwise for a single task, on its page.</small>
                </span>
              </label>
              <Field label="Account" hint="At its limit, another one does it">
                <select value={draft.orchestrator.profile ?? ''} onChange={(e) => senior({ profile: e.target.value || undefined })}>
                  <option value="">The usual one ({draft.default_profile})</option>
                  {Object.keys(draft.drivers).map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </Field>
              <Field label="Model">
                <select value={draft.orchestrator.model} onChange={(e) => senior({ model: e.target.value as AgentModel })}>
                  {AGENT_MODELS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="Effort">
                <select value={draft.orchestrator.effort} onChange={(e) => senior({ effort: e.target.value as EffortLevel })}>
                  {EFFORT_LEVELS.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </Field>
            </section>
          )}

          {draft.antigravity && (
            <section>
              <h2>
                Antigravity <small>{agy ? (agy.ok ? agy.detail : `Not usable: ${agy.detail}`) : ''}</small>
              </h2>
              <p className="muted">Google's agent can build what Claude planned, so your Claude accounts last longer. Claude still writes the plans and reads the finished work. What it reads of a project goes to Google.</p>
              <label className="opt">
                <input type="checkbox" checked={draft.antigravity.on} onChange={(e) => antigravity({ on: e.target.checked })} />
                <span>
                  Let Antigravity build<small>Claude suggests it with a plan where the work is small and follows what is there. You can choose otherwise on the task's page.</small>
                </span>
              </label>
              <Field label="Model" hint={agyModels.length ? 'For tasks where you choose none' : 'To be chosen here once it is on'}>
                <select value={draft.antigravity.model ?? ''} disabled={!agyModels.length} onChange={(e) => antigravity({ model: e.target.value || undefined })}>
                  <option value="">The one set in Antigravity</option>
                  {agyModels.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="Command" hint="Sign in with it once, in a terminal: agy login">
                <Text mono value={draft.antigravity.command} hint="agy" onChange={(v) => antigravity({ command: v ?? '' })} />
              </Field>
            </section>
          )}

          <section>
            <h2>Repositories</h2>
            <div className="row wrap">
              <button type="button" className="btn" disabled={!can} onClick={() => void command('Adding the repository', () => desk.addRepository())}>
                Add repository…
              </button>
              <a className="btn" href={to.fromGitHub()}>
                From GitHub…
              </a>
              <a className="btn" href={to.newProject}>
                New project…
              </a>
            </div>
            {Object.entries(draft.repos).map(([name, r]) => (
              <div key={name} className="group">
                <h3>
                  {name} <small className="mono">{r.path}</small>
                  <span className="grow" />
                  <button type="button" className="link" disabled={!can} onClick={() => setRemoving(name)}>
                    Remove…
                  </button>
                </h3>
                <Field label="Tests" hint="Run before a task's work reaches you. It is sent back while they fail">
                  <Text mono value={r.test_command} hint="npm test" onChange={(v) => repo(name, { test_command: v })} />
                </Field>
                <Field label="Starts the app" hint="For Preview">
                  <textarea className="mono" rows={Math.min(16, r.dev_command?.split('\n').length ?? 1)} value={r.dev_command ?? ''} placeholder="npm run dev" spellCheck={false} onChange={(e) => repo(name, { dev_command: e.target.value || undefined })} />
                </Field>
                <Field label="Its page" hint="Empty: the first address the command prints">
                  <Text mono value={r.dev_address} hint="http://localhost:3000" onChange={(v) => repo(name, { dev_address: v })} />
                </Field>
                <Field label="Prepares a chat's copy" hint="Run once when a chat starts">
                  <Text mono value={r.setup_command} hint="npm ci" onChange={(v) => repo(name, { setup_command: v })} />
                </Field>
                <Field label="Files to copy to a chat" hint="That git ignores, one per line. The agent can read them there">
                  <textarea className="mono" rows={Math.max(1, r.copy_files?.length ?? 0)} value={(r.copy_files ?? []).join('\n')} placeholder=".env" spellCheck={false} onChange={(e) => repo(name, { copy_files: e.target.value ? e.target.value.split('\n') : undefined })} />
                </Field>
                <Field label="A task's work comes as">
                  <select value={r.deliver ?? ''} onChange={(e) => repo(name, { deliver: (e.target.value || undefined) as Repo['deliver'] })}>
                    <option value="">{read.remote_delivers[name] === 'pr' ? 'Pull request, as its remote decides' : 'Branch on this Mac, as its remote decides'}</option>
                    <option value="pr">Pull request</option>
                    <option value="branch">Branch on this Mac</option>
                  </select>
                </Field>
                <div>
                  <PublishButton project={name} />
                </div>
              </div>
            ))}
          </section>

          <OnGitHub />

          <section>
            <h2>This app</h2>
            <p className="muted">
              Version {about?.version}. You are signed in to {about?.server}.
            </p>
            <div className="row wrap">
              <button type="button" className="btn" onClick={() => void attempt(() => desk.signOut())}>
                Sign out
              </button>
              <a className="btn" href={to.runs}>
                Past runs
              </a>
              <button type="button" className="btn" onClick={() => void desk.openLink(about?.server ?? '')}>
                Open Plan desk in the browser
              </button>
            </div>
          </section>
        </div>
      </div>
      {(patch || busy) && (
        <div className="bar">
          <span className="grow muted">{busy ? `${busy}…` : 'Not saved yet'}</span>
          {patch && (
            <>
              <button type="button" className="btn" disabled={!!busy} onClick={() => setDraft(structuredClone(read.config))}>
                Revert
              </button>
              <button
                type="button"
                className="btn ink"
                disabled={!!busy}
                onClick={async () => {
                  setBusy('Saving');
                  // An empty line is no file.
                  const files = Object.fromEntries(Object.entries(draft.repos).map(([n, r]) => [n, { ...r, copy_files: r.copy_files?.map((f) => f.trim()).filter(Boolean) }]));
                  const saved = await attempt(() => desk.changeSettings(patchOf(read.config, { ...draft, repos: files }) ?? {}));
                  setBusy(null);
                  if (!saved) return;
                  some.clear();
                  latest.current++;
                  setRead(saved);
                  // What was typed meanwhile is not saved yet, and stays.
                  setDraft((now) => (now === draft ? structuredClone(saved.config) : now));
                  lookAtRunner();
                  tell('Saved.');
                }}
              >
                Save
              </button>
            </>
          )}
        </div>
      )}
      {removing && (
        <Dialog label="Remove repository" onClose={() => setRemoving(null)}>
          <h2>Remove {removing}?</h2>
          <p>The runner no longer works on it. The folder stays where it is, and so do its tasks in Plan desk.</p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setRemoving(null)}>
              Go back
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={() => {
                const name = removing;
                setRemoving(null);
                void command('Removing the repository', () => desk.removeRepository(name));
              }}
            >
              Remove
            </button>
          </div>
        </Dialog>
      )}
      {restarting && (
        <Dialog label="Restart the runner" onClose={() => setRestarting(false)}>
          <h2>Restart the runner now?</h2>
          <p>
            {running === 1 ? 'One task is' : `${running} tasks are`} being worked on. {running === 1 ? 'Its agent is' : 'Their agents are'} stopped, and {running === 1 ? 'goes' : 'go'} on after the restart.
          </p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setRestarting(false)}>
              Go back
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={() => {
                setRestarting(false);
                void command('Restarting the runner', () => desk.setStartsAtLogin(true));
              }}
            >
              Restart
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function OnGitHub() {
  const { now, again } = useGitHub({});
  return (
    <section>
      <h2>GitHub</h2>
      {!now ? <p className="muted">Looking…</p> : now.account.ok ? <p className="muted">Signed in as {now.account.login}, with the GitHub CLI. Plan desk does not see its key.</p> : <Trouble account={now.account} again={again} />}
    </section>
  );
}

/** Accounts for which "Plan desk and…" was chosen and nothing ticked yet: the settings say the same as for "Plan desk only". */
const some = new Set<string>();

function AddServer({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState('');
  const add = () => {
    if (name.trim()) onAdd(name.trim());
    setName('');
  };
  return (
    <div className="row">
      <input type="text" aria-label="Name of a tool server" placeholder="Name of a tool server" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      <button type="button" className="btn" disabled={!name.trim()} onClick={add}>
        Add
      </button>
    </div>
  );
}
