import { Navigate } from 'react-router-dom';
import { EmptyState } from '../../design-system/components';
import { LockIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import { navSectionsFor } from './nav-items';

/** First live (not pending) screen the user may view, in sidebar order; null when there is none. */
export function firstAllowedPath(permissions: readonly string[]): string | null {
  for (const section of navSectionsFor(permissions)) {
    const item = section.items.find(candidate => !candidate.pending);
    if (item) return item.to;
  }
  return null;
}

/**
 * `/` and unknown URLs (Identity 1B): go to the first screen the user may view
 * instead of a fixed /items, so nobody lands on a no-access page by default.
 */
export function HomeRedirect() {
  const { permissions } = useCurrentUser();
  const target = firstAllowedPath(permissions ?? []);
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
