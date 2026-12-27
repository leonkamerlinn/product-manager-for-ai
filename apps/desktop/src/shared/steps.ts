/** What the runner's name of a step ("start:1") means to a person: what it is at, and in a word. */
const WORDS: Record<string, [string, string]> = {
  claim: ['Writing the plan', 'Planning'],
  plan: ['Writing the plan', 'Planning'],
  start: ['Building the plan', 'Building'],
  build: ['Building the plan', 'Building'],
  msg: ['Reading your message', 'Reading'],
  check: ['Checking what you asked', 'Checking'],
  verify: ['Checking the build', 'Being checked'],
  review: ['Reviewing the build', 'In review'],
  fix: ['Fixing what was sent back', 'Being fixed'],
  finish: ['Finishing the work', 'Being finished'],
  deliver: ['Putting it on GitHub', 'Going to GitHub'],
};
const wordsOf = (step: string): [string, string] | null => {
  const name = step.split(':')[0];
  return Object.hasOwn(WORDS, name) ? WORDS[name] : null;
};
export const stepWords = (step: string): string => wordsOf(step)?.[0] ?? step;
export const stepPart = (step: string): string | null => wordsOf(step)?.[1] ?? null;
