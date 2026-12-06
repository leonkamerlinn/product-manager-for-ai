// Crashes in this web app go onto the Problems page. Fire and forget: reporting never throws.
import { ApiError } from './api.ts';

let last = { key: '', at: 0 };

export function reportProblem(r: { message: string; stack?: string; page?: string; level?: 'warning' }): void {
  try {
    const key = `${r.message}|${(r.stack ?? '').slice(0, 300)}`;
    const t = Date.now();
    // The same crash from two listeners (or a render retry) is sent once.
    if (key === last.key && t - last.at < 2000) return;
    last = { key, at: t };
    void fetch('/api/problems/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: r.message.slice(0, 2000),
        stack: r.stack?.slice(0, 8000),
        page: r.page ?? (window.location.hash || '/'),
        level: r.level,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // nothing else to do
  }
}

/** A failed fetch: offline, or the server is restarting during a deploy. Not the app's fault. */
function networkFailure(e: unknown): boolean {
  return e instanceof TypeError && /fetch|load failed|network/i.test(e.message);
}

export function installReporters(): void {
  window.addEventListener('error', (e: ErrorEvent) => {
    // Errors from other origins (extensions, injected scripts) carry no details: "Script error."
    if (!e.error && (!e.message || e.message === 'Script error.')) return;
    try {
      if (e.filename && new URL(e.filename, window.location.href).origin !== window.location.origin) return;
    } catch {
      return;
    }
    const err = e.error instanceof Error ? e.error : null;
    reportProblem({ message: err ? `${err.name}: ${err.message}` : e.message, stack: err?.stack });
  });

  window.addEventListener('unhandledrejection', (e: PromiseRejectionEvent) => {
    const r = e.reason;
    // A refused API call is already recorded by the server when it matters.
    if (r instanceof ApiError || networkFailure(r) || (r instanceof Error && r.name === 'AbortError')) return;
    const err = r instanceof Error ? r : null;
    reportProblem({ message: err ? `${err.name}: ${err.message}` : `Unhandled promise rejection: ${String(r)}`, stack: err?.stack });
  });
}
