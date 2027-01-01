import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { BellIcon, ChevronDownIcon, KeyRoundIcon, LogOutIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import { roleNameOf } from '../../lib/auth-types';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]?.[0] ?? ''}${parts[parts.length - 1]?.[0] ?? ''}` : (parts[0] ?? '').slice(0, 2);
  return letters.toUpperCase() || '?';
}

interface UserMenuProps {
  onChangePassword: () => void;
  onLogout: () => void;
}

/**
 * Header user menu (Identity 1A): the signed-in user's name and role, with
 * "Phone notifications", "Change password" and "Log out". Arrow keys move between the items, Esc
 * closes and returns focus to the button, a click outside closes.
 */
export function UserMenu({ onChangePassword, onLogout }: UserMenuProps) {
  const user = useCurrentUser();
  const navigate = useNavigate();
  const roleLabel = roleNameOf(user);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
    function handlePointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  const items = [
    // P1b: this device's phone notifications, the screen-lock tick and "My devices".
    { label: 'Phone notifications', Icon: BellIcon, onSelect: () => void navigate('/settings/notifications') },
    { label: 'Change password', Icon: KeyRoundIcon, onSelect: onChangePassword },
    { label: 'Log out', Icon: LogOutIcon, onSelect: onLogout },
  ];

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = itemRefs.current.findIndex(item => item === document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      itemRefs.current[(current + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      itemRefs.current[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      close(false);
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`User menu: ${user.display_name}, ${roleLabel}`}
        onClick={() => setOpen(value => !value)}
        className="flex h-10 items-center gap-2 rounded-control px-1.5 text-left hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus md:pl-1.5 md:pr-2"
      >
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sidebar-item-active text-xs font-bold text-sidebar-text-active"
        >
          {initials(user.display_name)}
        </span>
        <span aria-hidden="true" className="app-header-user-name hidden min-w-0 flex-col leading-tight md:flex">
          <span className="max-w-[180px] truncate text-[13px] font-semibold text-ink">{user.display_name}</span>
          <span className="max-w-[180px] truncate text-[11px] font-medium text-ink-muted">{roleLabel}</span>
        </span>
        <ChevronDownIcon aria-hidden="true" className="hidden h-4 w-4 text-ink-muted md:block" />
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label="User menu"
          onKeyDown={handleMenuKeyDown}
          className="absolute right-0 top-full z-30 mt-1 flex w-60 flex-col rounded-card border border-line bg-canvas py-1 shadow-dropdown"
        >
          <div className="border-b border-line px-3 pb-2.5 pt-2">
            <p className="truncate text-[13px] font-semibold text-ink">{user.display_name}</p>
            <p className="truncate text-xs text-ink-muted">
              {user.username} · {roleLabel}
            </p>
          </div>
          <div className="pt-1">
            {items.map(({ label, Icon, onSelect }, index) => (
              <button
                key={label}
                ref={element => {
                  itemRefs.current[index] = element;
                }}
                type="button"
                role="menuitem"
                onClick={() => {
                  // Focus goes back to the menu button first, so a dialog opened
                  // by the item returns focus there when it closes.
                  close(true);
                  onSelect();
                }}
                className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[13px] font-medium text-ink hover:bg-canvas-hover focus-visible:bg-canvas-hover focus-visible:outline-none"
              >
                <Icon className="h-4 w-4 shrink-0 text-ink-secondary" />
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
