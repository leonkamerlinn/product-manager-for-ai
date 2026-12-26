// Who answers on a port of this Mac.
import { execFile } from 'node:child_process';
import { connect } from 'node:net';

const answersOn = (host: string, port: number) =>
  new Promise<boolean>((done) => {
    const line = connect({ host, port });
    const end = (yes: boolean) => {
      line.destroy();
      done(yes);
    };
    line.setTimeout(1500, () => end(false));
    line.once('connect', () => end(true));
    line.once('error', () => end(false));
  });

/** Null when nobody has the port. Without a process when it is not one of the owner's. */
export async function whoHas(port: number): Promise<{ name: string; pid: number | null } | null> {
  if (!(await Promise.all(['127.0.0.1', '::1'].map((host) => answersOn(host, port)))).some(Boolean)) return null;
  const said = await new Promise<string>((done) => {
    const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/sbin:/usr/bin` };
    execFile('lsof', ['-nP', '+c', '0', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { env, timeout: 5000 }, (_error, stdout) => done(stdout));
  });
  const pid = Number(/^p(\d+)$/m.exec(said)?.[1]) || null;
  return { name: /^c(.+)$/m.exec(said)?.[1].replace(/\\x20/g, ' ') ?? 'another program', pid };
}
