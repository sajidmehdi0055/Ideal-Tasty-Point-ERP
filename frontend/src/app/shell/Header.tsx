import { useState, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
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
}

/**
 * ERP Shell v2 header with the signed-in user's menu (Identity 1A: name, role,
 * "Change password", "Log out"). The approved Figma also shows a branch
 * switcher; it is intentionally NOT rendered because switching branches is
 * not built (ADR-0014 "Not in 1A") — the UI must not invent it.
 */
export function Header({ showMenuButton, onOpenNav, triggerRef }: HeaderProps) {
  const location = useLocation();
  const { title, crumbs } = getBreadcrumb(location.pathname);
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
      <div className="min-w-0 flex-1">
        {crumbs.length > 1 ? (
          <nav aria-label="Breadcrumb" className="hidden md:block">
            <ol className="flex items-center gap-1 text-xs font-medium text-ink-muted">
              {crumbs.slice(0, -1).map(crumb => (
                <li key={crumb} className="flex items-center gap-1">
                  {crumb}
                  <ChevronRightIcon className="h-3 w-3" />
                </li>
              ))}
              <li aria-current="page" className="text-ink-secondary">
                {crumbs[crumbs.length - 1]}
              </li>
            </ol>
          </nav>
        ) : null}
        {/* UI-REFRESH-001 (Direction A): 20px / 800 title on tablet and desktop. */}
        <h1 className="truncate text-base font-extrabold leading-tight tracking-tight text-ink md:text-[20px]">{title}</h1>
      </div>
      <div className="flex shrink-0 items-center gap-2 md:gap-3">
        <NotificationBell />
        <ThemeToggle />
        <UserMenu onChangePassword={() => setChangingPassword(true)} onLogout={() => void logout()} />
      </div>
      {changingPassword ? <ChangePasswordDialog onClose={() => setChangingPassword(false)} /> : null}
    </header>
  );
}
