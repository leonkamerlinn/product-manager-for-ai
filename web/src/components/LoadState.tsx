/** Above a page that couldn't refresh: what you see may be out of date, and it is trying again. */
export function RefreshNotice({ error }: { error: string }) {
  return (
    <p className="notice refresh-notice" role="status" title={error}>
      Couldn't refresh this page. Trying again…
    </p>
  );
}

/** A page with nothing to show: the error, and a way to try again. */
export function LoadError({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="load-error">
      <p className="error">{error}</p>
      <button type="button" className="button" onClick={retry}>
        Retry
      </button>
    </div>
  );
}
