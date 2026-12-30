import { Navigate } from 'react-router-dom';
import { EmptyState } from '../../design-system/components';
import { LockIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import type { Role } from '../../lib/auth-types';
import { LANDING_ORDER, navSectionsFor } from './nav-items';

/**
 * First live (not pending) screen the user may view, in LANDING_ORDER (not the menu's order); null when there is none.
 * A `notLanding` entry (Supplier payments, Mahir 4.4) counts only when nothing else is offered.
 */
export function firstAllowedPath(permissions: readonly string[], role?: Role): string | null {
  const place = (path: string) => (LANDING_ORDER.includes(path) ? LANDING_ORDER.indexOf(path) : LANDING_ORDER.length);
  const live = navSectionsFor(permissions, role)
    .flatMap(section => section.items.filter(item => !item.pending))
    .sort((a, b) => place(a.to) - place(b.to));
  return (live.find(item => !item.notLanding) ?? live[0])?.to ?? null;
}

/**
 * `/` and unknown URLs (Identity 1B): go to the first screen the user may view
 * instead of a fixed /items, so nobody lands on a no-access page by default.
 */
export function HomeRedirect() {
  const { permissions, role } = useCurrentUser();
  const target = firstAllowedPath(permissions ?? [], role);
  if (target) return <Navigate to={target} replace />;
  return (
    <div className="rounded-card border border-line bg-canvas shadow-card">
      <EmptyState
        icon={<LockIcon />}
        title="No screens yet"
        message="No screens are assigned to you yet. Ask an Owner to give you permissions."
      />
    </div>
  );
}
