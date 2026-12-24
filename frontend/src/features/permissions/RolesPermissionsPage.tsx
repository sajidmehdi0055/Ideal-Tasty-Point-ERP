import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  EmptyState,
  ErrorState,
  getButtonClassName,
  LoadingState,
  Modal,
  NoAccessState,
  PageIntro,
  useToast,
} from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { formatDate, formatDateTime } from '../../lib/format';
import { getPermissionMatrix, putCustomRole } from './api';
import { describePermissionError, isRoleChanged } from './messages';
import { RoleSaveError, RoleTypeBadges } from './parts';
import { isCustomRoleBase, type CustomRoleEntry, type PermissionMatrix, type RoleListEntry } from './types';

const COLUMNS: readonly ColumnDef[] = [
  { id: 'role', label: 'Role', required: true, minWidth: 170 },
  { id: 'type', label: 'Type', required: true, minWidth: 160, defaultWidth: 250 },
  { id: 'staff', label: 'Staff', required: true, minWidth: 75, defaultWidth: 130 },
  { id: 'permissions', label: 'Permissions', required: true, minWidth: 118, defaultWidth: 130 },
  { id: 'changed', label: 'Last changed', required: true, minWidth: 125, defaultWidth: 180 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 234, defaultWidth: 260, align: 'right', resizable: false },
];

/** One line about each built-in role (approved design); a custom role shows the Owner's own note. */
const BUILT_IN_NOTES: Record<string, string> = {
  OWNER: 'Everything, always',
  MANAGER: 'Everything except Owner-only permissions',
  STORE_KEEPER: 'Store, transfers, counts, wastage',
  KITCHEN: 'Sees its own kitchen only',
  CASHIER: 'Orders, payments, own shift',
  ACCOUNTANT: 'Supplier payments and balances',
  STATION: 'One login per kitchen screen',
};

export const newRolePath = '/admin/permissions/roles/new';
export const editRolePath = (key: string) => `/admin/permissions/roles/${encodeURIComponent(key)}`;
export const copyRolePath = (key: string) => `${newRolePath}?copy=${encodeURIComponent(key)}`;

/** Administration → Roles & permissions (`/admin/permissions`, Mahir 7.1): every role. Needs `users.manage` (Owner only). */
export function RolesPermissionsPage() {
  const can = useCan();
  if (!can('users.manage')) {
    return <NoAccessState title="You don't have access to Roles & permissions" who="an Owner" />;
  }
  return <RolesContent />;
}

function RolesContent() {
  const settings = useTableSettings('admin-roles', COLUMNS);
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [matrix, setMatrix] = useState<PermissionMatrix | null>(null);
  const [switching, setSwitching] = useState<CustomRoleEntry | null>(null);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const result = await getPermissionMatrix();
        if (ignore) return;
        setMatrix(result);
        setStatus('live');
      } catch (error) {
        if (ignore) return;
        setLoadError(describePermissionError(error));
        setStatus('error');
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  const roles = matrix?.role_list ?? [];
  const total = matrix?.catalog.length ?? 0;

  let body;
  if (status === 'loading') body = <LoadingState label="Loading roles…" rows={8} />;
  else if (status === 'error') body = <ErrorState title="Couldn't load the roles" message={loadError} onRetry={reload} />;
  else if (roles.length === 0) {
    body = <EmptyState title="No roles to show" message="The server did not send its list of roles. Update the server, then open this page again." />;
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Roles">
        {roles.map(role => (
          <RoleRow key={role.key} role={role} total={total} onSwitch={setSwitching} />
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Roles & permissions"
        description="What each role may do. The Owner always has every permission."
        actions={
          <>
            <Link to="/admin/permissions/who" className={getButtonClassName({ variant: 'secondary' })}>
              Who can do what
            </Link>
            <Link to="/admin/permissions/compare" className={getButtonClassName({ variant: 'secondary' })}>
              Compare all roles
            </Link>
            <Link to={newRolePath} className={getButtonClassName()}>
              New role
            </Link>
          </>
        }
      />
      <section aria-label="Roles & permissions" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      <p className="text-[12.5px] leading-5 text-ink-muted">
        A role is never deleted: switch a custom role off once nobody has it, and its history stays.
      </p>
      {switching ? (
        <SwitchRoleDialog
          role={switching}
          onDone={() => {
            setSwitching(null);
            reload();
          }}
          onClose={() => setSwitching(null)}
        />
      ) : null}
    </div>
  );
}

function RoleRow({ role, total, onSwitch }: { role: RoleListEntry; total: number; onSwitch: (role: CustomRoleEntry) => void }) {
  const note = role.kind === 'CUSTOM' ? role.description : BUILT_IN_NOTES[role.key];
  const rowAction = getButtonClassName({ variant: 'secondary', size: 'xs' });
  return (
    <DataRow data-testid={`role-${role.key}`}>
      <DataCell wrap>
        <span className="flex flex-col gap-0.5 py-2">
          <span className="text-[13.5px] font-semibold break-words">{role.name}</span>
          {note ? <span className="text-[12.5px] text-ink-muted break-words">{note}</span> : null}
        </span>
      </DataCell>
      <DataCell wrap>
        <RoleTypeBadges role={role} />
      </DataCell>
      <DataCell>
        <span className="tabular-nums">{role.staff_active}</span>
        {role.staff_inactive > 0 ? <span className="text-ink-muted"> + {role.staff_inactive} inactive</span> : null}
      </DataCell>
      <DataCell className="tabular-nums">{role.key === 'OWNER' ? 'All' : `${role.permission_count} of ${total}`}</DataCell>
      <DataCell className="text-ink-secondary!">
        {role.last_changed_at ? (
          <span className="flex flex-col leading-tight" title={formatDateTime(role.last_changed_at)}>
            <span>{formatDate(role.last_changed_at)}</span>
            {role.last_changed_by_name ? <span className="truncate text-xs text-ink-muted">by {role.last_changed_by_name}</span> : null}
          </span>
        ) : role.editable ? (
          'Starting values'
        ) : (
          'Never'
        )}
      </DataCell>
      <DataCell align="right" wrap>
        {role.editable ? (
          <span className="flex flex-wrap justify-end gap-1.5 py-1">
            {role.kind === 'CUSTOM' ? (
              <Button size="xs" variant="ghost" aria-label={`Switch ${role.active ? 'off' : 'on'} ${role.name}`} onClick={() => onSwitch(role)}>
                {role.active ? 'Switch off' : 'Switch on'}
              </Button>
            ) : null}
            <Link to={editRolePath(role.key)} aria-label={`Edit ${role.name}`} className={rowAction}>
              Edit
            </Link>
            {isCustomRoleBase(role.base_role) ? (
              <Link to={copyRolePath(role.key)} aria-label={`Copy ${role.name}`} className={rowAction}>
                Copy
              </Link>
            ) : null}
          </span>
        ) : (
          <span className="text-ink-muted">Cannot be changed</span>
        )}
      </DataCell>
    </DataRow>
  );
}

function SwitchRoleDialog({ role, onDone, onClose }: { role: CustomRoleEntry; onDone: () => void; onClose: () => void }) {
  const toast = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<{ message: string; changed: boolean }>();
  const action = role.active ? 'Switch off' : 'Switch on';

  async function confirm() {
    setSubmitting(true);
    setFailure(undefined);
    try {
      await putCustomRole(role.key, {
        name: role.name, description: role.description, active: !role.active, permissions: role.permissions, revision: role.revision,
      });
      toast.success({
        title: role.active ? 'Role switched off' : 'Role switched on',
        detail: role.active ? `${role.name} can no longer be given to anyone.` : `${role.name} can be given to people again.`,
      });
      onDone();
    } catch (error) {
      const changed = isRoleChanged(error);
      setFailure({
        changed,
        message: changed ? 'Someone else changed this role in the meantime, so nothing was changed. Load the list again.' : describePermissionError(error),
      });
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`${action} ${role.name}?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant={role.active ? 'danger' : 'primary'} onClick={() => void confirm()} loading={submitting} disabled={failure?.changed ?? false}>
            {action}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {failure ? <RoleSaveError message={failure.message} onReload={failure.changed ? onDone : undefined} /> : null}
        <p className="text-[13.5px] text-ink-secondary">
          {role.active
            ? 'A role can be switched off only when no active person has it. It stays in the list with its history, and can be switched on again.'
            : 'The role can then be given to people again, with the permissions it had.'}
        </p>
      </div>
    </Modal>
  );
}
