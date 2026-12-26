// The page of an app that was just started: whether it is there, and what counts as a failure.
import { inWords } from '../../../../runner/preview.ts';

/** `status`: what it answers with, when that is an error and stays one. */
export type Waited = { there: true; status: number | null } | { there: false; why: string };

export const portOf = (address: string): number => {
  const { port, protocol } = new URL(address);
  return Number(port) || (protocol === 'https:' ? 443 : 80);
};

/** How often it is asked, how long nothing may be printed, how long it may take at all, and how long an error has to stay. */
const USUAL = { every: 500, silent: 180_000, most: 900_000, poor: 10_000 };

/** Asks for the page until it answers. `heard`: when the command printed something last. `why` is empty when `signal` ended it. */
export async function waitForPage(o: { address: string; heard: () => number; signal: AbortSignal; ms?: Partial<typeof USUAL> }): Promise<Waited> {
  const ms = { ...USUAL, ...o.ms };
  const began = Date.now();
  let poor: number | null = null;
  for (;;) {
    if (o.signal.aborted) return { there: false, why: '' };
    const [silent, late] = [Math.max(began, o.heard()) + ms.silent - Date.now(), began + ms.most - Date.now()];
    if (late <= 0) return { there: false, why: `Nothing answered at ${o.address} in ${inWords(ms.most)}.` };
    if (silent <= 0) return { there: false, why: `Nothing answered at ${o.address}, and it printed nothing for ${inWords(ms.silent)}.` };
    const status = await fetch(o.address, { redirect: 'manual', signal: AbortSignal.any([o.signal, AbortSignal.timeout(Math.min(silent, late))]) }).then(
      (answer) => {
        void answer.body?.cancel().catch(() => {});
        return answer.status;
      },
      () => null,
    );
    if (status !== null && status < 400) return { there: true, status: null };
    // Many answer with an error while they start.
    if (status !== null && Date.now() - (poor ??= Date.now()) >= ms.poor) return { there: true, status };
    await new Promise((r) => setTimeout(r, ms.every));
  }
}
