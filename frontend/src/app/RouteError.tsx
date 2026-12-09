import { useEffect } from 'react';
import { useRouteError } from 'react-router-dom';
import { Button } from '../design-system/components';
import { isStaleChunkError, reloadOnceForStaleChunks } from '../lib/stale-chunks';

/**
 * Route error element: a screen could not be shown. After a deploy that is
 * almost always a chunk of the old version that no longer exists — the page
 * reloads once by itself (guarded against loops); if that did not help, it
 * says so in plain words with a Reload button.
 */
export function RouteError() {
  const error = useRouteError();
  const stale = isStaleChunkError(error);
  useEffect(() => {
    if (stale) reloadOnceForStaleChunks();
  }, [stale]);

  return (
    <div role="alert" className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      <p className="text-lg font-bold text-ink">{stale ? 'The app was updated' : 'Something went wrong'}</p>
      <p className="max-w-[460px] text-[13.5px] text-ink-secondary">
        {stale
          ? 'A new version is available. Reload the page to continue — your saved data is safe.'
          : 'This screen could not be shown. Reload the page to try again — your saved data is safe.'}
      </p>
      <div className="pt-2">
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    </div>
  );
}
