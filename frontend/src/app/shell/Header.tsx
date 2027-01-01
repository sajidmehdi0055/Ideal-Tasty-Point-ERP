import { createContext, useContext, useState, type RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { ChangePasswordDialog } from '../../features/auth/ChangePassword';
import { Tooltip } from '../../design-system/components/Tooltip';
import { ChevronRightIcon, MenuIcon } from '../../design-system/icons';
import { getBreadcrumb } from './breadcrumbs';
import { ThemeToggle } from './ThemeToggle';
import { NotificationBell } from '../../features/notifications/NotificationBell';
import { UserMenu } from './UserMenu';

interface HeaderProps {
  /** Mobile layout only: the button that opens the navigation drawer. */
  showMenuButton: boolean;
  onOpenNav: () => void;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** The header's page slot (Counter v2 Part 1: the Counter's tabs sit in the header row). */
  slotRef?: (element: HTMLDivElement | null) => void;
}

/**
 * The header's page slot: the element a page may portal its own header controls into (only the Counter's
 * view tabs use it, docs/engineering/pos-counter-v2-part1-contract.md 1). Null outside the app shell
 * (tests rendering a page alone): the page then shows the controls in its own body.
 */
export const HeaderSlotContext = createContext<HTMLElement | null>(null);

export function useHeaderSlot(): HTMLElement | null {
  return useContext(HeaderSlotContext);
}

/**
 * ERP Shell v2 header with the signed-in user's menu (Identity 1A: name, role,
 * "Change password", "Log out"). The approved Figma also shows a branch
 * switcher; it is intentionally NOT rendered because switching branches is
 * not built (ADR-0014 "Not in 1A") — the UI must not invent it.
 */
export function Header({ showMenuButton, onOpenNav, triggerRef, slotRef }: HeaderProps) {
  const location = useLocation();
  const { title, crumbs, links } = getBreadcrumb(location.pathname);
  const { logout } = useAuth();
  const [changingPassword, setChangingPassword] = useState(false);

  return (
    <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center gap-2 border-b border-line bg-canvas px-2 md:gap-4 md:px-gutter">
      {showMenuButton ? (
        <Tooltip content="Open navigation" side="bottom" describe={false}>
          <button
            ref={triggerRef}
            type="button"
            onClick={onOpenNav}
            aria-label="Open navigation"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            <MenuIcon className="h-5 w-5" />
          </button>
        </Tooltip>
      ) : null}
      {/* Clipped: with the Counter's tabs in the slot there is no room left, and the path must not show behind them. */}
      <div className="app-header-title min-w-0 flex-1 overflow-hidden">
        {crumbs.length > 1 ? (
          <nav aria-label="Breadcrumb" className="hidden md:block">
            <ol className="flex items-center gap-1 text-xs font-medium text-ink-muted">
              {crumbs.slice(0, -1).map(crumb => (
                <li key={crumb} className="flex items-center gap-1">
                  {links?.[crumb] ? (
                    <Link to={links[crumb]} className="text-info-700 underline-offset-2 hover:underline">
                      {crumb}
                    </Link>
                  ) : (
                    crumb
                  )}
                  <ChevronRightIcon className="h-3 w-3" />
                </li>
              ))}
              <li aria-current="page" className="min-w-0 truncate text-ink-secondary">
                {crumbs[crumbs.length - 1]}
              </li>
            </ol>
          </nav>
        ) : null}
        {/* UI-REFRESH-001 (Direction A): 20px / 800 title on tablet and desktop. */}
        <h1 className="truncate text-base font-extrabold leading-tight tracking-tight text-ink md:text-[20px]">{title}</h1>
      </div>
      <div ref={slotRef} data-testid="header-slot" className="flex min-w-0 shrink items-center overflow-x-auto [scrollbar-width:none] empty:hidden [&::-webkit-scrollbar]:hidden" />
      <div className="flex shrink-0 items-center gap-2 md:gap-3">
        <NotificationBell />
        <ThemeToggle />
        <UserMenu onChangePassword={() => setChangingPassword(true)} onLogout={() => void logout()} />
      </div>
      {changingPassword ? <ChangePasswordDialog onClose={() => setChangingPassword(false)} /> : null}
    </header>
  );
}
