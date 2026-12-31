import { useCallback, useState } from 'react';
import { categoryOf, type NavSection } from './nav-items';
import { getLocalStorage, safeStorageGet, safeStorageSet } from '../../lib/safe-storage';

/**
 * Per-device UI preferences for the ERP Shell v2 sidebar. These are
 * conveniences only (never business data), so storage failures are silent
 * and fall back to the default: rail collapsed. Which category is open is not
 * stored (UI-MENU-001, useOpenCategory): it lives as long as the app is open.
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

/**
 * The open main category (null: none). One for the whole shell, so the menu shows what the user left open when it is
 * closed and opened again (PKQ-353). When the page moves to another category, that one opens.
 */
export function useOpenCategory(sections: readonly NavSection[], pathname: string): [string | null, (category: string | null) => void] {
  const pageCategory = categoryOf(sections, pathname);
  const [openCategory, setOpenCategory] = useState(pageCategory);
  const [prevPageCategory, setPrevPageCategory] = useState(pageCategory);
  // Adjusted during render, as in AppShell.
  if (pageCategory !== prevPageCategory) {
    setPrevPageCategory(pageCategory);
    setOpenCategory(pageCategory);
  }
  return [openCategory, setOpenCategory];
}
