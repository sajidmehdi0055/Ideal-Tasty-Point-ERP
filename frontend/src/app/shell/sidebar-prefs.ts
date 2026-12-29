import { useCallback, useState } from 'react';
import { getLocalStorage, safeStorageGet, safeStorageSet } from '../../lib/safe-storage';

/**
 * Per-device UI preferences for the ERP Shell v2 sidebar. These are
 * conveniences only (never business data), so storage failures are silent
 * and fall back to the default: rail collapsed. Which category is open is not
 * stored (UI-MENU-001): it follows the page.
 */
export const SIDEBAR_PINNED_KEY = 'itp-erp:sidebar-pinned';

function readPinned(): boolean {
  const storage = getLocalStorage();
  return storage ? safeStorageGet(storage, SIDEBAR_PINNED_KEY) === 'true' : false;
}

export function useSidebarPinned(): [boolean, (pinned: boolean) => void] {
  const [pinned, setPinnedState] = useState(readPinned);
  const setPinned = useCallback((next: boolean) => {
    const storage = getLocalStorage();
    if (storage) safeStorageSet(storage, SIDEBAR_PINNED_KEY, String(next));
    setPinnedState(next);
  }, []);
  return [pinned, setPinned];
}
