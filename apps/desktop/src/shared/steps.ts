/** What the runner's name of a step ("start:1") means to a person. */
const WORDS: Record<string, string> = {
  claim: 'Writing the plan',
  plan: 'Writing the plan',
  start: 'Building the plan',
  build: 'Building the plan',
  msg: 'Reading your message',
  check: 'Checking what you asked',
};
export function stepWords(step: string): string {
  const name = step.split(':')[0];
  return Object.hasOwn(WORDS, name) ? WORDS[name] : step;
}
