/**
 * After a deploy, a tab opened on the old version asks for screen chunks whose
 * hashed file names no longer exist (ADR-0021 slice C splits the app into
 * chunks). Vite reports a failed preload with the `vite:preloadError` event;
 * a failed lazy import throws in the screen. Both are answered by ONE reload,
 * which fetches the new index.html and its chunks. A second failure within a
 * minute is not reloaded again (no loop): the route error screen then says the
 * app was updated and offers a Reload button.
 */
const RELOAD_KEY = 'itp-erp:stale-chunk-reload';
const LOOP_GUARD_MS = 60_000;

interface ReloadDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  reload: () => void;
  now: () => number;
}

const defaults = (): ReloadDeps => ({
  storage: window.sessionStorage,
  reload: () => window.location.reload(),
  now: () => Date.now(),
});

/** Reloads the page unless it was already reloaded for this reason within the last minute; true when it reloads. */
export function reloadOnceForStaleChunks(deps: ReloadDeps = defaults()): boolean {
  let last = 0;
  try {
    last = Number(deps.storage.getItem(RELOAD_KEY) ?? 0);
  } catch {
    return false; // No storage (private mode): never risk a reload loop.
  }
  if (deps.now() - last < LOOP_GUARD_MS) return false;
  try {
    deps.storage.setItem(RELOAD_KEY, String(deps.now()));
  } catch {
    return false;
  }
  deps.reload();
  return true;
}

/** True for the errors a missing chunk produces in Chrome, Firefox and Safari (and Vite's preload helper). */
export function isStaleChunkError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i.test(text);
}

/** Installs the `vite:preloadError` handler (once, in main.tsx). */
export function installStaleChunkReload(target: Window = window, deps?: ReloadDeps): () => void {
  const onPreloadError = (event: Event) => {
    // preventDefault stops Vite from re-throwing the error; only when we reload.
    if (reloadOnceForStaleChunks(deps)) event.preventDefault();
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
}
