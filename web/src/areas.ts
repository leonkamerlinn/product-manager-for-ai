// The area of a task is the short label Claude puts before the title ("Chart: crosshair sync").
// At most three words and 24 characters, starting with a letter, so a sentence with a colon
// isn't an area; "Q7:" style question numbers aren't either.
const AREA_RE = /^([A-Za-z][\w&/.-]*(?: [\w&/.-]+){0,2}):\s/;

export function areaOf(title: string): string | null {
  const m = AREA_RE.exec(title);
  if (!m || m[1].length > 24 || /^Q\d+$/i.test(m[1])) return null;
  return m[1];
}
