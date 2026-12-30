import { useEffect, useLayoutEffect, useRef, type MouseEvent, type Ref } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useNavBadge, useNavBadgeTotal } from '../../lib/nav-badges';
import { preloadRoute } from '../routes';
import { categoryOf, navPathFor, type NavItem, type NavSection } from './nav-items';
import { Tooltip } from '../../design-system/components/Tooltip';
import {
  ChevronDownIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PinIcon,
  XIcon,
} from '../../design-system/icons';

/**
 * ERP Shell v2 sidebar pieces (owner-approved Figma 2026-09-27, file
 * N9KkqXIQuvCUj9NVAj6Cx4, components section 86:2):
 *  - SidebarRail: the 64px icons-only rail (desktop/tablet default).
 *  - SidebarPanel: the 264px expanded sidebar, in three variants —
 *      `pinned` (in the page flow), `peek` (floats over content, opened by
 *      hover/keyboard on desktop or by tap on touch) and `drawer` (mobile).
 * Open/close behaviour of the sidebar lives in AppShell. The menu has two levels (UI-MENU-001,
 * docs/engineering/side-menu-1-contract.md): main categories, one open at a time, and their entries.
 */

const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sidebar-text-active';

/**
 * The peek opens under the pointer, over the rail's icons, and what the user left open may lie where an icon was. For
 * this long after it opened, a click in the rail's strip means the icon that was there; for a hover peek also later, as
 * long as the pointer has not moved since.
 */
export const PEEK_CLICK_GUARD_MS = 1000;
/** After a press on an icon: the second click of a double click. */
export const DOUBLE_CLICK_GUARD_MS = 500;
const POINTER_STILL_PX = 3;

/** Where the rail's icons were when the peek covered them. */
export interface CoveredRail {
  openedBy: 'hover' | 'press';
  right: number;
  icons: readonly { category: string; top: number; bottom: number }[];
}

export function coverRail(rail: HTMLElement | null, openedBy: CoveredRail['openedBy']): CoveredRail | undefined {
  if (!rail) return undefined;
  const icons = [...rail.querySelectorAll<HTMLElement>('[data-rail-category]')].map(icon => {
    const { top, bottom } = icon.getBoundingClientRect();
    return { category: icon.dataset.railCategory ?? '', top, bottom };
  });
  return { openedBy, right: rail.getBoundingClientRect().right, icons };
}

const activeBar = 'before:absolute before:rounded-r-sm before:bg-sidebar-indicator before:w-[3px]';

/** The entry a category shows directly instead of opening: the only one its user has. */
function directItem(section: NavSection): NavItem | null {
  return section.items.length === 1 ? (section.items[0] ?? null) : null;
}

function groupId(prefix: string, label: string) {
  return `${prefix}-group-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}

function Brand() {
  return (
    <>
      {/* Placeholder mark: the official Ideal Tasty Point logo goes here unchanged once supplied. */}
      <span aria-hidden="true" className="h-8 w-8 shrink-0 rounded-control bg-sidebar-border" />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate text-sm font-bold text-ink">Ideal Tasty Point</span>
        <span className="text-[11px] font-medium text-sidebar-text">ERP</span>
      </span>
    </>
  );
}

export type SidebarPanelVariant = 'pinned' | 'peek' | 'drawer';

interface SidebarPanelProps {
  variant: SidebarPanelVariant;
  /** The sections this user may see (see navSectionsFor). */
  sections: readonly NavSection[];
  navLabel: string;
  /** The open category and its setter (useOpenCategory). */
  openCategory: string | null;
  onOpenCategory: (category: string | null) => void;
  /** peek opened with the mouse or a tap: the rail under it. */
  coveredRail?: CoveredRail | undefined;
  onNavigate?: (() => void) | undefined;
  /** peek: keep the sidebar open (becomes `pinned`). */
  onPin?: (() => void) | undefined;
  /** pinned: return to the collapsed rail. */
  onCollapse?: (() => void) | undefined;
  /** drawer: close button. */
  onClose?: (() => void) | undefined;
  /** Index of the category (or direct link) to focus when the panel mounts. */
  autoFocusIndex?: number | undefined;
  firstLinkRef?: Ref<HTMLElement> | undefined;
}

export function SidebarPanel({
  variant,
  sections,
  navLabel,
  openCategory,
  onOpenCategory,
  coveredRail,
  onNavigate,
  onPin,
  onCollapse,
  onClose,
  autoFocusIndex,
  firstLinkRef,
}: SidebarPanelProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  const autoFocusIndexRef = useRef(autoFocusIndex);
  const { pathname } = useLocation();
  const activePath = navPathFor(pathname);
  const pageCategory = categoryOf(sections, pathname);
  const navigate = useNavigate();
  // While set, clicks in the rail's strip mean its icons (handleCoveredClick). `at`: where the pointer last was in time.
  const guardRef = useRef<{ rail: CoveredRail; byHover: boolean; until: number; at: { x: number; y: number } | null } | null>(null);
  useLayoutEffect(() => {
    if (!coveredRail) return;
    const byHover = coveredRail.openedBy === 'hover';
    guardRef.current = { rail: coveredRail, byHover, until: Date.now() + (byHover ? PEEK_CLICK_GUARD_MS : DOUBLE_CLICK_GUARD_MS), at: null };
  }, [coveredRail]);

  function handleGuardMove(event: MouseEvent) {
    const guard = guardRef.current;
    if (!guard) return;
    const at = { x: event.clientX, y: event.clientY };
    const inTime = Date.now() < guard.until;
    const moved = guard.at !== null && Math.hypot(at.x - guard.at.x, at.y - guard.at.y) > POINTER_STILL_PX;
    if (at.x > guard.rail.right || (!inTime && (moved || !guard.byHover))) guardRef.current = null;
    else if (inTime || guard.at === null) guard.at = at;
  }

  /** A click meant for a rail icon that the peek has covered does what the icon does, not what lies there now. */
  function handleCoveredClick(event: MouseEvent) {
    const guard = guardRef.current;
    // detail 0: pressed with the keyboard, which means what has the focus.
    if (!guard || event.detail === 0 || event.clientX > guard.rail.right) return;
    if (!guard.byHover && Date.now() >= guard.until) return;
    const icon = guard.rail.icons.find(({ top, bottom }) => event.clientY >= top && event.clientY < bottom);
    const section = icon && sections.find(candidate => candidate.label === icon.category);
    if (!section) return;
    guardRef.current = { ...guard, byHover: false, until: Date.now() + DOUBLE_CLICK_GUARD_MS };
    const direct = directItem(section);
    // The icon's own link lies there still: let the browser follow it (Ctrl+click too).
    if (direct && event.target instanceof Element && event.target.closest('a')?.getAttribute('href') === direct.to) return;
    event.preventDefault();
    event.stopPropagation();
    if (direct) void navigate(direct.to);
    else onOpenCategory(section.label);
  }

  // The pinned menu keeps the page's own entry in sight when the page changes. Never in a peek: its first rows stay
  // where the rail's icons were.
  useEffect(() => {
    if (variant !== 'pinned') return;
    rootRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [pathname, variant]);

  // Layout effect (not a plain effect): when the peek opens from keyboard
  // focus on the rail, the rail becomes inert in the same commit, so focus
  // must move into the panel before the browser drops it from the rail.
  useLayoutEffect(() => {
    const index = autoFocusIndexRef.current;
    if (index === undefined) return;
    const target = rowRefs.current[index] ?? rootRef.current?.querySelector<HTMLElement>('nav a, nav button, button');
    target?.focus();
  }, []);

  return (
    <div
      ref={rootRef}
      className="flex h-full w-[264px] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-text"
    >
      <div className="flex h-16 shrink-0 items-center gap-2.5 border-b border-sidebar-border px-4">
        <Brand />
        {variant === 'drawer' ? (
          <Tooltip content="Close navigation" side="bottom" describe={false}>
            <button
              type="button"
              aria-label="Close navigation"
              onClick={onClose}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-sidebar-text hover:bg-sidebar-item-hover hover:text-ink ${focusRing}`}
            >
              <XIcon className="h-[18px] w-[18px]" />
            </button>
          </Tooltip>
        ) : null}
      </div>

      <nav aria-label={navLabel} onClickCapture={handleCoveredClick} onMouseMove={handleGuardMove} className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 py-2">
        {sections.map((section, index) => {
          const setRow = (element: HTMLElement | null) => {
            rowRefs.current[index] = element;
            if (index === 0 && firstLinkRef) {
              if (typeof firstLinkRef === 'function') firstLinkRef(element);
              else firstLinkRef.current = element;
            }
          };
          const direct = directItem(section);
          if (direct) {
            const active = direct.to === activePath;
            const Icon = section.icon;
            return (
              <Link
                key={section.label}
                ref={setRow}
                to={direct.to}
                aria-current={active ? 'page' : undefined}
                onClick={onNavigate}
                onMouseEnter={() => preloadRoute(direct.to)}
                onFocus={() => preloadRoute(direct.to)}
                className={`${CATEGORY_ROW} ${active ? `bg-sidebar-item-active text-sidebar-text-active ${activeBar} before:-left-3 before:inset-y-2` : IDLE_ROW}`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" />
                <span className="min-w-0 flex-1 truncate">{direct.label}</span>
                <NavBadge path={direct.to} label={direct.label} noun={direct.badgeNoun ?? 'late'} />
                <PendingTag item={direct} />
              </Link>
            );
          }
          const open = openCategory === section.label;
          const listId = groupId(`sidebar-${variant}`, section.label);
          return (
            <div key={section.label}>
              <CategoryButton
                section={section}
                open={open}
                current={section.label === pageCategory}
                listId={listId}
                buttonRef={setRow}
                onClick={() => onOpenCategory(open ? null : section.label)}
              />
              <ul id={listId} hidden={!open} className="mb-1.5 ml-5 mt-0.5 flex flex-col gap-px border-l border-sidebar-border pl-2 [&[hidden]]:hidden">
                {section.items.map(item => {
                  const active = item.to === activePath;
                  return (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        aria-current={active ? 'page' : undefined}
                        onClick={onNavigate}
                        onMouseEnter={() => preloadRoute(item.to)}
                        onFocus={() => preloadRoute(item.to)}
                        className={`relative flex h-11 items-center gap-2 rounded-control pl-2.5 pr-2 text-[13px] transition-colors can-hover:h-[34px] ${focusRing} ${
                          active
                            ? `bg-sidebar-item-active font-semibold text-sidebar-text-active ${activeBar} before:-left-[9px] before:inset-y-2`
                            : `font-medium ${IDLE_ROW}`
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <NavBadge path={item.to} label={item.label} noun={item.badgeNoun ?? 'late'} />
                        <PendingTag item={item} />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      {variant === 'drawer' ? null : (
        <div className="shrink-0 border-t border-sidebar-border p-3">
          <button
            type="button"
            onClick={variant === 'peek' ? onPin : onCollapse}
            className={`flex h-9 w-full items-center gap-2.5 rounded-control px-3 text-[13px] font-medium text-sidebar-text hover:bg-sidebar-item-hover hover:text-ink ${focusRing}`}
          >
            {variant === 'peek' ? (
              <PinIcon className="h-[18px] w-[18px] shrink-0" />
            ) : (
              <PanelLeftCloseIcon className="h-[18px] w-[18px] shrink-0" />
            )}
            {variant === 'peek' ? 'Pin sidebar' : 'Collapse sidebar'}
          </button>
        </div>
      )}
    </div>
  );
}

const IDLE_ROW = 'text-sidebar-text hover:bg-sidebar-item-hover hover:text-ink';
/** 38px and the 2px gap: the pitch of the rail's icons, so a peek puts a category's row where its icon was, as long as none above it is open. */
const CATEGORY_ROW = `relative flex h-11 w-full shrink-0 items-center gap-2.5 rounded-control pl-3 pr-2 text-left text-sm font-semibold transition-colors can-hover:h-[38px] ${focusRing}`;

/** What a category's count counts, for screen readers: the word of its counted entries. */
function badgeNounOf(section: NavSection): string {
  return section.items.find(item => item.badgeNoun)?.badgeNoun ?? 'late';
}

interface CategoryButtonProps {
  section: NavSection;
  open: boolean;
  /** The page shown belongs to this category. */
  current: boolean;
  listId: string;
  buttonRef: Ref<HTMLButtonElement>;
  onClick: () => void;
}

/** A main category of the panel; closed, it shows its entries' counts together. */
function CategoryButton({ section, open, current, listId, buttonRef, onClick }: CategoryButtonProps) {
  const count = useNavBadgeTotal(section.items.map(item => item.to));
  const Icon = section.icon;
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-expanded={open}
      aria-controls={listId}
      onClick={onClick}
      className={`${CATEGORY_ROW} ${
        current ? `text-sidebar-text-active hover:bg-sidebar-item-hover ${open ? '' : 'bg-sidebar-item-active'}` : open ? 'text-ink hover:bg-sidebar-item-hover' : IDLE_ROW
      }`}
    >
      <Icon className="h-[18px] w-[18px] shrink-0" />
      <span className="min-w-0 flex-1 truncate">{section.label}</span>
      {open ? null : <CountTag count={count} noun={badgeNounOf(section)} testId={`category-badge-${section.label}`} title={`${section.label}: ${count} ${badgeNounOf(section)}`} />}
      <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
}

function PendingTag({ item }: { item: NavItem }) {
  if (!item.pending) return null;
  return <span className="shrink-0 rounded-sm bg-sidebar-pending-bg px-1.5 py-0.5 text-[10px] font-semibold text-sidebar-pending-text">Pending</span>;
}

interface SidebarRailProps {
  sections: readonly NavSection[];
  /** Rail's bottom button: pins the sidebar (mouse) or opens it (touch). */
  onExpand: () => void;
  expandLabel: string;
  expandRef?: Ref<HTMLButtonElement> | undefined;
  /** Keyboard focus landed on the rail entry at this index. */
  onLinkFocus?: ((index: number) => void) | undefined;
  /** A category's icon was pressed: open the sidebar on it. */
  onOpenCategory?: ((index: number, category: string) => void) | undefined;
}

/** One icon per main category; a category with one entry is a link to it. */
export function SidebarRail({ sections, onExpand, expandLabel, expandRef, onLinkFocus, onOpenCategory }: SidebarRailProps) {
  const { pathname } = useLocation();
  const activePath = navPathFor(pathname);
  return (
    <div className="flex h-full w-16 flex-col items-center border-r border-sidebar-border bg-sidebar pb-3 pt-[11px]">
      <span aria-hidden="true" className="mt-1 h-8 w-8 shrink-0 rounded-control bg-sidebar-border" />
      {/* No overflow clipping here: the hover tooltips extend past the rail's
          right edge. When the module list outgrows the viewport, move the
          tooltip to a portal before adding overflow-y-auto. */}
      <nav aria-label="Primary" className="mt-3 flex w-full flex-1 flex-col items-center border-t border-sidebar-border pt-3">
        {sections.map((section, index) => (
          <RailCategory
            key={section.label}
            section={section}
            current={section.items.some(item => item.to === activePath)}
            onFocus={() => onLinkFocus?.(index)}
            onOpen={() => onOpenCategory?.(index, section.label)}
          />
        ))}
      </nav>
      <div className="flex w-full shrink-0 justify-center border-t border-sidebar-border pt-2">
        <Tooltip content={expandLabel} side="right" describe={false}>
          <button
            ref={expandRef}
            type="button"
            aria-label={expandLabel}
            onClick={onExpand}
            className={`flex h-10 w-10 items-center justify-center rounded-control text-sidebar-text hover:bg-sidebar-item-hover hover:text-ink ${focusRing}`}
          >
            <PanelLeftOpenIcon className="h-5 w-5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

interface RailCategoryProps {
  section: NavSection;
  current: boolean;
  onFocus: () => void;
  onOpen: () => void;
}

/** One icon of the rail, with the counts of its entries together, also in its name for screen readers. */
function RailCategory({ section, current, onFocus, onOpen }: RailCategoryProps) {
  const count = useNavBadgeTotal(section.items.map(item => item.to));
  const direct = directItem(section);
  const label = direct?.label ?? section.label;
  const name = `${label}${direct?.pending ? ' (pending)' : ''}${count > 0 ? `, ${count} ${badgeNounOf(section)}` : ''}`;
  const className = `group relative flex h-11 w-11 shrink-0 items-center justify-center rounded-control transition-colors can-hover:h-10 can-hover:w-10 ${focusRing} ${
    current ? `bg-sidebar-item-active text-sidebar-text-active ${activeBar} before:-left-2.5 before:inset-y-2.5` : IDLE_ROW
  }`;
  const Icon = section.icon;
  const content = (
    <>
      <Icon className="h-5 w-5" />
      {count > 0 ? (
        <span
          aria-hidden="true"
          data-testid={`rail-badge-${section.label}`}
          className="absolute -right-0.5 top-0 min-w-[16px] rounded-full bg-danger-solid px-1 text-center text-[9.5px] font-bold leading-4 text-white"
        >
          {count > 9 ? '9+' : count}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 hidden -translate-y-1/2 whitespace-nowrap rounded-control bg-action px-2.5 py-1.5 text-xs font-medium text-on-action shadow-dropdown can-hover:group-hover:block"
      >
        {label}
      </span>
    </>
  );
  if (!direct) {
    return (
      <button type="button" data-rail-category={section.label} aria-label={name} aria-haspopup="true" aria-current={current ? 'true' : undefined} onClick={onOpen} onFocus={onFocus} className={className}>
        {content}
      </button>
    );
  }
  return (
    <Link
      to={direct.to}
      data-rail-category={section.label}
      aria-label={name}
      aria-current={current ? 'page' : undefined}
      onMouseEnter={() => preloadRoute(direct.to)}
      onFocus={() => {
        preloadRoute(direct.to);
        onFocus();
      }}
      className={className}
    >
      {content}
    </Link>
  );
}

/** A count set by a screen (lib/nav-badges), e.g. late riders (POS-4 14.1); nothing when 0. */
function NavBadge({ path, label, noun }: { path: string; label: string; noun: string }) {
  const count = useNavBadge(path);
  return <CountTag count={count} noun={noun} testId={`nav-badge-${path}`} title={`${label}: ${count} ${noun}`} />;
}

function CountTag({ count, noun, testId, title }: { count: number; noun: string; testId: string; title: string }) {
  if (count === 0) return null;
  return (
    <span className="shrink-0 rounded-full bg-danger-solid px-1.5 py-0.5 text-[10px] font-bold text-white" data-testid={testId} title={title}>
      {count > 9 ? '9+' : count}
      <span className="sr-only"> {noun}</span>
    </span>
  );
}
