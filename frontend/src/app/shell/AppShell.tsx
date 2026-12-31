import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { coverRail, SidebarPanel, SidebarRail, type CoveredRail } from './Sidebar';
import { CopyBar } from './CopyBar';
import { Header, HeaderSlotContext } from './Header';
import { useOpenCategory, useSidebarPinned } from './sidebar-prefs';
import { useMediaQuery } from '../../lib/use-media-query';
import { useCurrentUser } from '../../lib/auth';
import { navSectionsFor } from './nav-items';

/** Hover must rest this long on the rail before the peek opens (avoids accidental opens). */
export const PEEK_OPEN_DELAY_MS = 150;
/** Grace period after the pointer leaves before the peek closes. */
export const PEEK_CLOSE_DELAY_MS = 300;

/**
 * ERP Shell v2 (owner-approved 2026-09-27). Behaviour is chosen by input
 * type, not only by width:
 *  - < 768px (mobile): no rail; the header's menu button opens a modal drawer.
 *  - ≥ 768px: an icons-only rail by default, or the full sidebar if the user
 *    pinned it (remembered per device).
 *      · Mouse/trackpad (`hover: hover` + `pointer: fine`): resting on the rail
 *        opens a non-modal "peek" over the content; leaving closes it.
 *        Keyboard focus on a rail link opens it too. The rail's bottom button
 *        pins the sidebar.
 *      · Touch (no hover): the rail's bottom button opens the peek as a modal
 *        overlay with a scrim; tapping the scrim, a link or Esc closes it.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { permissions, role } = useCurrentUser();
  const sections = useMemo(() => navSectionsFor(permissions ?? [], role), [permissions, role]);
  const isWide = useMediaQuery('(min-width: 768px)');
  const canHover = useMediaQuery('(hover: hover) and (pointer: fine)');
  const [pinnedPreference, setPinned] = useSidebarPinned();
  // POS-2 11.1: the Counter (/pos) opens with the sidebar collapsed to the rail, whatever the pinned preference
  // (the preference itself is kept for the other screens), and uses the whole width.
  const { pathname } = useLocation();
  const fullWidth = pathname === '/pos';
  const pinned = pinnedPreference && !fullWidth;
  const [peekOpen, setPeekOpen] = useState(false);
  const [peekFocusIndex, setPeekFocusIndex] = useState<number | undefined>(undefined);
  // UI-MENU-001: one open category for rail, peek, pinned menu and drawer, so it is still open on coming back.
  const [openCategory, setOpenCategory] = useOpenCategory(sections, pathname);
  const [coveredRail, setCoveredRail] = useState<CoveredRail | undefined>(undefined);
  const railRef = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The header's page slot (the Counter's tabs, pos-counter-v2-part1-contract 1): set once the header is mounted.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);

  const navTriggerRef = useRef<HTMLButtonElement>(null);
  const railExpandRef = useRef<HTMLButtonElement>(null);
  const drawerFirstLinkRef = useRef<HTMLElement>(null);
  const wasDrawerOpenRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const pointerDownRef = useRef(false);
  const peekRef = useRef<HTMLDivElement>(null);

  // Crossing the breakpoint resets whichever overlay belongs to the other
  // layout, so it doesn't reappear open later. Adjusted during render
  // (React's documented pattern for resetting state on a derived-value
  // change) rather than in an effect, so there is no extra commit.
  // Switching between mouse and touch (e.g. a detachable tablet) also drops
  // an open peek, since it would change between non-modal and modal.
  const [prevLayout, setPrevLayout] = useState({ isWide, canHover });
  if (isWide !== prevLayout.isWide || canHover !== prevLayout.canHover) {
    setPrevLayout({ isWide, canHover });
    setPeekOpen(false);
    if (isWide) setDrawerOpen(false);
  }

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);
  // A hover timer started before a breakpoint/input change must not fire
  // afterwards and re-open the peek in the new layout.
  useEffect(() => {
    clearTimer();
  }, [isWide, canHover, clearTimer]);

  const showPeek = isWide && !pinned && peekOpen;
  const peekIsModal = showPeek && !canHover;
  const drawerIsOpen = !isWide && drawerOpen;

  const openPeek = useCallback(
    (focusIndex?: number, category?: string) => {
      clearTimer();
      setCoveredRail(category === undefined ? undefined : coverRail(railRef.current, 'press'));
      if (category !== undefined) setOpenCategory(category);
      setPeekFocusIndex(focusIndex);
      setPeekOpen(true);
    },
    [clearTimer, setOpenCategory],
  );
  const closePeek = useCallback(() => {
    clearTimer();
    setPeekOpen(false);
  }, [clearTimer]);

  // Return focus to the menu button after the mobile drawer closes. Runs in
  // an effect (after the DOM commit removed `inert` from the content) because
  // focus() inside an inert subtree is a no-op. Skipped when the close was
  // the widen-to-desktop auto-close: the menu button no longer exists there.
  useEffect(() => {
    if (wasDrawerOpenRef.current && !drawerOpen && !isWide) navTriggerRef.current?.focus();
    wasDrawerOpenRef.current = drawerOpen;
  }, [drawerOpen, isWide]);

  // Move focus into the drawer when it opens, so keyboard/screen-reader
  // users land inside it instead of on the now-inert menu button.
  useEffect(() => {
    if (drawerIsOpen) drawerFirstLinkRef.current?.focus();
  }, [drawerIsOpen]);

  // Escape closes the drawer or the peek.
  useEffect(() => {
    if (!drawerIsOpen && !showPeek) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (drawerIsOpen) {
        setDrawerOpen(false);
        return;
      }
      // A non-modal (hover) peek may be open while the user works in the
      // content; Esc there belongs to the content, not to the sidebar.
      const focusInPeek = peekRef.current?.contains(document.activeElement) ?? false;
      if (!peekIsModal && !focusInPeek) return;
      clearTimer();
      setPeekOpen(false);
      // Keep keyboard users on the rail instead of dropping focus to <body>
      // when the peek (which held focus) unmounts.
      window.setTimeout(() => railExpandRef.current?.focus(), 0);
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [drawerIsOpen, showPeek, peekIsModal, clearTimer]);

  const hoverPeekEnabled = isWide && canHover && !pinned;

  function handleMouseEnter() {
    hoveringRef.current = true;
    if (!hoverPeekEnabled) return;
    clearTimer();
    if (!peekOpen) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setPeekFocusIndex(undefined);
        setCoveredRail(coverRail(railRef.current, 'hover'));
        setPeekOpen(true);
      }, PEEK_OPEN_DELAY_MS);
    }
  }

  function handleMouseLeave() {
    hoveringRef.current = false;
    if (!hoverPeekEnabled) return;
    clearTimer();
    if (peekOpen) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setPeekOpen(false);
      }, PEEK_CLOSE_DELAY_MS);
    }
  }

  function handleRailLinkFocus(index: number) {
    if (!hoverPeekEnabled) return;
    if (pointerDownRef.current) return;
    openPeek(index);
  }

  function handleRegionBlur(event: FocusEvent<HTMLElement>) {
    if (!hoverPeekEnabled || !peekOpen) return;
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    if (hoveringRef.current) return;
    closePeek();
  }

  // Pinning/collapsing swaps the rail region in or out from under the
  // pointer without a mouseleave, so the hover flag must be reset by hand.
  function pin() {
    hoveringRef.current = false;
    setPinned(true);
    closePeek();
  }

  function collapse() {
    hoveringRef.current = false;
    setPinned(false);
  }

  function closeModalPeekFromScrim() {
    closePeek();
    window.setTimeout(() => railExpandRef.current?.focus(), 0);
  }

  function handleRailExpand() {
    if (canHover) {
      pin();
    } else {
      openPeek(0);
    }
  }

  const contentInert = drawerIsOpen || peekIsModal;

  return (
    <div className="flex min-h-screen bg-canvas-muted">
      {isWide && pinned ? (
        <aside className="sticky top-0 h-screen shrink-0">
          <SidebarPanel
            variant="pinned"
            sections={sections}
            openCategory={openCategory}
            onOpenCategory={setOpenCategory}
            navLabel="Primary"
            onCollapse={collapse}
          />
        </aside>
      ) : null}

      {isWide && !pinned ? (
        <aside
          className="sticky top-0 z-40 h-screen shrink-0"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onPointerDown={event => {
            // A peek opening between press and release would swallow the click on the icon (also one opening right now).
            if (event.target instanceof Node && railRef.current?.contains(event.target)) closePeek();
            pointerDownRef.current = true;
            window.setTimeout(() => {
              pointerDownRef.current = false;
            }, 0);
          }}
          onBlur={handleRegionBlur}
        >
          <div ref={railRef} className="h-full" inert={showPeek} data-testid="sidebar-rail">
            <SidebarRail
              sections={sections}
              onExpand={handleRailExpand}
              expandLabel={canHover ? 'Pin sidebar' : 'Expand navigation'}
              expandRef={railExpandRef}
              onLinkFocus={handleRailLinkFocus}
              onOpenCategory={openPeek}
            />
          </div>
          {showPeek ? (
            <div
              ref={peekRef}
              className="fixed inset-y-0 left-0 z-40 shadow-peek"
              role={peekIsModal ? 'dialog' : undefined}
              aria-modal={peekIsModal ? true : undefined}
              aria-label={peekIsModal ? 'Primary navigation' : undefined}
              data-testid="sidebar-peek"
            >
              <SidebarPanel
                variant="peek"
                sections={sections}
                navLabel="Primary (expanded)"
                openCategory={openCategory}
                onOpenCategory={setOpenCategory}
                coveredRail={coveredRail}
                onNavigate={peekIsModal ? closePeek : undefined}
                onPin={pin}
                autoFocusIndex={peekIsModal ? (peekFocusIndex ?? 0) : peekFocusIndex}
              />
            </div>
          ) : null}
        </aside>
      ) : null}

      {!isWide ? (
        <aside
          inert={!drawerOpen}
          role="dialog"
          aria-modal={drawerOpen}
          aria-label="Primary navigation"
          className={`fixed inset-y-0 left-0 z-40 transition-transform duration-200 ${
            drawerOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          <SidebarPanel
            variant="drawer"
            sections={sections}
            openCategory={openCategory}
            onOpenCategory={setOpenCategory}
            navLabel="Primary"
            onNavigate={() => setDrawerOpen(false)}
            onClose={() => setDrawerOpen(false)}
            firstLinkRef={drawerFirstLinkRef}
          />
        </aside>
      ) : null}

      {drawerIsOpen || peekIsModal ? (
        // Pointer-only dismiss target; keyboard users close with Esc or the close/link controls.
        <div
          aria-hidden="true"
          data-testid="sidebar-scrim"
          className="fixed inset-0 z-30 bg-overlay"
          onClick={() => (drawerIsOpen ? setDrawerOpen(false) : closeModalPeekFromScrim())}
        />
      ) : null}

      {/* Inert while a modal overlay is open, so Tab/Shift+Tab can't reach it. */}
      <div className="flex min-h-screen min-w-0 flex-1 flex-col" inert={contentInert} data-testid="shell-content">
        <CopyBar />
        <Header showMenuButton={!isWide} onOpenNav={() => setDrawerOpen(true)} triggerRef={navTriggerRef} slotRef={setHeaderSlot} />
        {/* Page gutter: 16px on phones, 28px (--itp-gutter) from tablet up. */}
        <main className="flex-1 p-4 md:p-gutter">
          <div className={fullWidth ? 'w-full' : 'mx-auto w-full max-w-[1600px]'}>
            <HeaderSlotContext.Provider value={headerSlot}>{children}</HeaderSlotContext.Provider>
          </div>
        </main>
      </div>
    </div>
  );
}
