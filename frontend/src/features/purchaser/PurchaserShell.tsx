import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ClipboardListIcon, ReceiptTextIcon, UserIcon } from '../../design-system/icons';
import { useAuth, useCan } from '../../lib/auth';
import { ChangePasswordDialog } from '../auth/ChangePassword';
import { NotificationBell } from '../notifications/NotificationBell';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { UserMenu } from '../../app/shell/UserMenu';
import { ACCOUNT_TAB, ACCOUNT_TEXT, EXPENSE_TEXT, ORDERS_TEXT, PURCHASES_TEXT, SHELL_TEXT } from './messages';
import { clearPhotoUrls } from './photo-url';

/** The top bar title for a purchaser route. */
export function purchaserTitle(pathname: string): string {
  if (/^\/buy\/orders\/[^/]+\/new$/.test(pathname) || /^\/buy\/purchases\/[^/]+\/edit$/.test(pathname)) return 'Record purchase';
  if (/^\/buy\/orders\/[^/]+$/.test(pathname)) return 'Order';
  if (/^\/buy\/purchases\/[^/]+$/.test(pathname)) return 'Purchase';
  if (pathname.startsWith('/buy/purchases')) return PURCHASES_TEXT.title;
  // PUR-2 (pur-2-contract 13.1).
  if (pathname === '/buy/account/expense') return EXPENSE_TEXT.title;
  if (pathname.startsWith('/buy/account')) return ACCOUNT_TEXT.title;
  if (pathname.startsWith('/notifications')) return 'Notifications';
  if (pathname.startsWith('/settings/notifications')) return SHELL_TEXT.phoneNotifications;
  return ORDERS_TEXT.title;
}

/**
 * The Purchaser's phone-first shell (pur-1-contract 4.1, 13.1): a top bar
 * (title, notification bell, user menu with Log out) and a bottom tab bar
 * "Orders" | "Purchases" (| "Account" with purchaser.account.own, PUR-2 13.1); no sidebar. A PURCHASER gets it whatever extra codes
 * an Owner grants him. Rendered inside SignedInApp, so the bell and the one
 * live stream work; the shell asks the stream for the two purchaser topics
 * (contract 10.2) while it is open. Touch targets are at least 44 px; the
 * content is capped to a phone-like width on a desktop.
 */
export function PurchaserShell({ children }: { children: ReactNode }) {
  const { logout } = useAuth();
  const location = useLocation();
  const can = useCan();
  // PUR-2 (13.1): the Account tab and its live topic for a holder of purchaser.account.own.
  const hasAccount = can('purchaser.account.own');
  const [changingPassword, setChangingPassword] = useState(false);
  useExtraLiveTopics(hasAccount ? ['PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT'] : ['PURCHASER_PO', 'PURCHASER_PURCHASE']);
  // Object URLs of bill photos never outlive the purchaser's session on this tab (13.8).
  useEffect(() => () => clearPhotoUrls(), []);

  const tab = (to: string, label: string, Icon: typeof ClipboardListIcon, active: boolean) => (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[12px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
        active ? 'text-action' : 'text-ink-muted hover:text-ink'
      }`}
    >
      <Icon className="h-5 w-5" aria-hidden="true" />
      {label}
    </Link>
  );
  const onPurchases = location.pathname.startsWith('/buy/purchases');
  const onAccount = location.pathname.startsWith('/buy/account');
  const onOrders = !onPurchases && !onAccount && (location.pathname === '/buy' || location.pathname.startsWith('/buy/orders'));

  return (
    <div className="flex min-h-dvh flex-col bg-canvas-sunken text-ink" data-testid="purchaser-shell">
      <header className="sticky top-0 z-20 border-b border-line bg-canvas">
        <div className="mx-auto flex h-14 w-full max-w-[640px] items-center gap-2 px-3">
          <h1 className="min-w-0 flex-1 truncate text-[17px] font-extrabold tracking-tight">{purchaserTitle(location.pathname)}</h1>
          <NotificationBell />
          <UserMenu onChangePassword={() => setChangingPassword(true)} onLogout={() => void logout()} />
        </div>
      </header>
      <main className="mx-auto w-full max-w-[640px] flex-1 px-3 pb-28 pt-3">{children}</main>
      <nav
        aria-label={SHELL_TEXT.tabsLabel}
        className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-canvas pb-[env(safe-area-inset-bottom)]"
      >
        <div className="mx-auto flex w-full max-w-[640px]">
          {tab('/buy', SHELL_TEXT.ordersTab, ClipboardListIcon, onOrders)}
          {tab('/buy/purchases', SHELL_TEXT.purchasesTab, ReceiptTextIcon, onPurchases)}
          {hasAccount ? tab('/buy/account', ACCOUNT_TAB, UserIcon, onAccount) : null}
        </div>
      </nav>
      {changingPassword ? <ChangePasswordDialog onClose={() => setChangingPassword(false)} /> : null}
    </div>
  );
}
