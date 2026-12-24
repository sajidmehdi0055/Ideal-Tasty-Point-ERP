import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button } from '../../design-system/components';
import { CircleAlertIcon } from '../../design-system/icons';
import { ROLE_LABELS } from '../../lib/auth-types';
import type { RoleListEntry } from './types';

/** Small pieces shared by the roles list, the role editor, its review step and Compare all roles (Mahir 7.1). */

export const BACK_LINK_CLASS =
  'w-fit rounded-control text-[13px] font-semibold text-ink-secondary underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus';

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={BACK_LINK_CLASS}>
      ← {children}
    </Link>
  );
}

/** A refused save; `onReload` is given when only loading the role again helps (409 ROLE_CHANGED). */
export function RoleSaveError({ message, onReload }: { message: string; onReload?: (() => void) | undefined }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
      <CircleAlertIcon className="h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1 basis-64">{message}</p>
      {onReload ? (
        <Button size="sm" variant="secondary" onClick={onReload}>
          Load it again
        </Button>
      ) : null}
    </div>
  );
}

export function RoleTypeBadges({ role }: { role: RoleListEntry }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {role.kind === 'CUSTOM' ? (
        <Badge tone="info" className="whitespace-normal!">
          Custom, based on {ROLE_LABELS[role.base_role]}
        </Badge>
      ) : (
        <Badge>Built-in</Badge>
      )}
      {role.active ? null : <Badge tone="warning">Switched off</Badge>}
    </span>
  );
}
