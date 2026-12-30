import { useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { Link, Navigate, NavLink, useLocation } from 'react-router-dom';
import { Badge, Button, Input, NoAccessState, Tooltip } from '../../../design-system/components';
import { UploadIcon } from '../../../design-system/icons';
import { useCurrentUser } from '../../../lib/auth';
import { can, canAny, NO_PERMISSION_MESSAGE, type CurrentUser, type PermissionCode } from '../../../lib/auth-types';
import { NOT_SELLABLE_TEXT } from '../messages';
import type { NotSellableReason } from '../types';

/**
 * POS setup tabs (docs/engineering/pos-1-contract.md 8.1): every `/pos-setup/*`
 * screen shows the tabs the user may see, in this order.
 */
export interface PosTab {
  to: string;
  label: string;
  /** Visible with at least one of these. */
  permissions: readonly PermissionCode[];
}

export const POS_TABS: readonly PosTab[] = [
  { to: '/pos-setup/menu', label: 'Menu', permissions: ['menu.view'] },
  { to: '/pos-setup/deals', label: 'Deals', permissions: ['menu.view'] },
  // Mahir 3.3 (D-2): the add-ons page is the Add-ons studio (rules + the items that offer a group).
  { to: '/pos-setup/addons', label: 'Add-ons studio', permissions: ['menu.view'] },
  // Mahir 3.1 (D-2): variants are menu (menu.view to see, menu.manage to change).
  { to: '/pos-setup/variants', label: 'Variants', permissions: ['menu.view'] },
  { to: '/pos-setup/prices', label: 'Prices', permissions: ['menu.view'] },
  // Mahir 3.6a: the bulk edit grid and the Menu check panel (menu.manage; prices in it with menu.price).
  { to: '/pos-setup/bulk', label: 'Bulk edit', permissions: ['menu.manage'] },
  // Mahir 3.6b: selling price groups (menu.view to see, menu.price to change).
  { to: '/pos-setup/price-groups', label: 'Price groups', permissions: ['menu.view'] },
  { to: '/pos-setup/departments', label: 'Departments', permissions: ['menu.view', 'pos.setup'] },
  { to: '/pos-setup/counters', label: 'Counters', permissions: ['pos.setup'] },
  { to: '/pos-setup/tables', label: 'Tables', permissions: ['pos.setup'] },
  { to: '/pos-setup/waiters', label: 'Waiters', permissions: ['pos.setup'] },
  { to: '/pos-setup/ready-notes', label: 'Ready notes', permissions: ['pos.setup'] },
  // Mahir 9.4: customer groups and levels.
  { to: '/pos-setup/customers', label: 'Groups & levels', permissions: ['pos.setup'] },
  // CRM-2: the limits of the customer lists.
  { to: '/pos-setup/customer-lists', label: 'Customer lists', permissions: ['pos.setup'] },
  // Mahir 8.5 (T-9): the kitchen and the delivery limit.
  { to: '/pos-setup/time-limits', label: 'Time limits', permissions: ['pos.setup'] },
  // The preparation time of every item on one page (item-preparation-time-contract.md 1).
  { to: '/pos-setup/prep-times', label: 'Preparation time', permissions: ['menu.manage'] },
  { to: '/pos-setup/preview', label: 'Preview', permissions: ['menu.view'] },
  // Mahir 3.5 (D-2): who changed what — menu.manage or menu.price (menu.view alone is not enough).
  { to: '/pos-setup/changes', label: 'Menu changes', permissions: ['menu.manage', 'menu.price'] },
];

export function posTabsFor(user: Pick<CurrentUser, 'permissions'>): PosTab[] {
  return POS_TABS.filter(tab => canAny(user, tab.permissions));
}

/** `/pos-setup`: the first tab the user may see. */
export function PosSetupHome() {
  const user = useCurrentUser();
  const first = posTabsFor(user)[0];
  if (!first) return <NoAccessState title="You don't have access to POS setup" who="" message={NO_PERMISSION_MESSAGE} />;
  return <Navigate to={first.to} replace />;
}

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `tab-3d -mb-px flex items-center whitespace-nowrap border-b-2 pb-2.5 pt-3 text-[13.5px] leading-[normal] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
    isActive ? 'border-action font-bold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
  }`;

export function PosSetupTabs() {
  const user = useCurrentUser();
  const { pathname } = useLocation();
  const strip = useRef<HTMLElement>(null);
  // The strip is wider than the screen: bring the open tab into view (jsdom has no scrollIntoView).
  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [pathname]);
  return (
    <div className="flex items-end gap-4 overflow-x-auto border-b border-line">
      <nav ref={strip} aria-label="POS setup" className="flex flex-1 gap-5">
        {posTabsFor(user).map(tab => (
          <NavLink key={tab.to} to={tab.to} className={tabClass}>
            {tab.label}
          </NavLink>
        ))}
      </nav>
      {/* ADR-0017 D-01: the import tool is Owner only (data.import). */}
      {can(user, 'data.import') ? (
        <Link
          to="/admin/import"
          className="mb-2 flex shrink-0 items-center gap-1.5 text-[13px] font-semibold text-ink-secondary hover:text-ink"
        >
          <UploadIcon className="h-4 w-4" />
          Import menu
        </Link>
      ) : null}
    </div>
  );
}

/** A `/pos-setup/*` screen: tabs, then the screen; a user without the screen's permission sees "no access". */
export function PosSetupScreen({
  permissions,
  title,
  children,
}: {
  permissions: readonly PermissionCode[];
  title: string;
  children: ReactNode;
}) {
  const user = useCurrentUser();
  return (
    <div className="flex flex-col gap-5">
      <PosSetupTabs />
      {canAny(user, permissions) ? (
        children
      ) : (
        <NoAccessState title={`You don't have access to ${title}`} who="" message={NO_PERMISSION_MESSAGE} />
      )}
    </div>
  );
}

// --- Urdu fields (8.3) -----------------------------------------------------
/** System fonts first; Urdu fonts only when installed (no font file or package is added). */
export const URDU_FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Nastaliq Urdu', 'Noto Naskh Arabic', 'Jameel Noori Nastaleeq', sans-serif";
export const URDU_PLACEHOLDER = 'اردو نام (اختیاری)';

/** An Urdu name / label input: right to left, `lang="ur"`. */
export function UrduInput(props: Omit<ComponentProps<typeof Input>, 'dir' | 'lang'>) {
  return <Input dir="rtl" lang="ur" placeholder={URDU_PLACEHOLDER} style={{ fontFamily: URDU_FONT_STACK }} {...props} />;
}

/** Urdu text under an English name in lists. */
export function UrduText({ children, className = 'break-words' }: { children: string | null | undefined; className?: string }) {
  if (!children) return null;
  return (
    <span dir="rtl" lang="ur" className={`block text-[12.5px] text-ink-secondary ${className}`} style={{ fontFamily: URDU_FONT_STACK }}>
      {children}
    </span>
  );
}

/** An empty Urdu field is sent as null (8.3); otherwise trimmed. */
export function urduValue(text: string): string | null {
  const value = text.trim();
  return value === '' ? null : value;
}

// --- Status --------------------------------------------------------------
/** Active / Off, or "Not on POS" with the reason as tooltip (8.2). */
export function MenuStatusBadge({
  active,
  sellable,
  reason,
}: {
  active: boolean;
  sellable?: boolean;
  reason?: NotSellableReason | null;
}) {
  if (!active) {
    return (
      <Badge tone="neutral" dot>
        Off
      </Badge>
    );
  }
  if (sellable === false) {
    const text = (reason && NOT_SELLABLE_TEXT[reason]) ?? 'Not offered on the POS now';
    return (
      <Tooltip content={text}>
        <span tabIndex={0} className="inline-flex rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
          <Badge tone="warning" dot>
            Not on POS
          </Badge>
          <span className="sr-only">: {text}</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Badge tone="success" dot>
      Active
    </Badge>
  );
}

export function OnOffBadge({ active, on = 'Active', off = 'Off' }: { active: boolean; on?: string; off?: string }) {
  return (
    <Badge tone={active ? 'success' : 'neutral'} dot>
      {active ? on : off}
    </Badge>
  );
}

/** Edit and Switch off / Switch on of one row of a setup list. */
export function RowActions({ name, active, busy, onEdit, onSwitch }: { name: string; active: boolean; busy: boolean; onEdit: () => void; onSwitch: (next: boolean) => void }) {
  const next = active ? 'off' : 'on';
  return (
    <div className="flex justify-end gap-2 whitespace-nowrap">
      <Button size="xs" variant="secondary" onClick={onEdit} aria-label={`Edit ${name}`}>
        Edit
      </Button>
      <Button size="xs" variant={active ? 'danger-text' : 'secondary'} loading={busy} onClick={() => onSwitch(!active)} aria-label={`Switch ${next} ${name}`}>
        Switch {next}
      </Button>
    </div>
  );
}

// --- Messages ------------------------------------------------------------
export function ErrorBanner({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm text-danger-700">
      {children}
    </p>
  );
}

/** Sort order input value → number (0 … 9999), or an error text. */
export function parseSortOrder(text: string): { value: number } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { value: 0 };
  if (!/^\d{1,4}$/.test(trimmed)) return { error: 'Use a whole number from 0 to 9999.' };
  return { value: Number(trimmed) };
}

/** Name check shared by the setup forms (contract 5.1: trimmed, 1 … max characters). */
export function nameError(text: string, max: number, what = 'a name'): string | undefined {
  const value = text.trim();
  if (value === '') return `Enter ${what}.`;
  if (value.length > max) return `Use at most ${max} characters.`;
  return undefined;
}
