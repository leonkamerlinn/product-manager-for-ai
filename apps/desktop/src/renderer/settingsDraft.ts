// The change between the settings as they were read and as they are in the form.
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the runner is told: only what differs; null puts a setting back to its usual value. Null when nothing does. */
export function patchOf(before: object, after: object): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};
  const [was, now] = [before as Record<string, unknown>, after as Record<string, unknown>];
  // By what was there: accounts and repositories come and go another way.
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const [a, b] = [was[key], now[key]];
    if (key === 'drivers' || key === 'repos') {
      const named: Record<string, unknown> = {};
      for (const name of Object.keys(isObject(a) ? a : {})) {
        const [x, y] = [(a as Record<string, unknown>)[name], isObject(b) ? b[name] : undefined];
        const fields = isObject(x) && isObject(y) ? patchOf(x, y) : null;
        if (fields) named[name] = fields;
      }
      if (Object.keys(named).length) patch[key] = named;
    } else if ((key === 'orchestrator' || key === 'antigravity') && isObject(a) && isObject(b)) {
      const fields = patchOf(a, b);
      if (fields) patch[key] = fields;
    } else if (JSON.stringify(a) !== JSON.stringify(b)) patch[key] = b === undefined || b === '' ? null : b;
  }
  return Object.keys(patch).length ? patch : null;
}
