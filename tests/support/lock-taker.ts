// One process that wants a repository's lock (see tests/runner-lock.test.ts).
// Arguments: the runner's home, the repository, a log file, how long to hold (ms), when to start (epoch ms).
import { appendFileSync } from 'node:fs';
import { withRepoLock } from '../../runner/lock.ts';

const [home, repo, log, hold, startAt] = process.argv.slice(2);
// Everyone goes at the same instant, whatever each process needed to start.
while (Date.now() < Number(startAt)) {
  // spin
}
await withRepoLock(home, repo, async () => {
  appendFileSync(log, `start ${process.pid}\n`);
  await new Promise((r) => setTimeout(r, Number(hold)));
  appendFileSync(log, `end ${process.pid}\n`);
});
