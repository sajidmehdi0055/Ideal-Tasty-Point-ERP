import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  Tooltip,
  useToast,
} from '../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useTableSettings,
  type ColumnDef,
} from '../../design-system/data-table';
import { UsersIcon } from '../../design-system/icons';
import { useCurrentUser } from '../../lib/auth';
import { can, ROLE_LABELS, roleNameOf } from '../../lib/auth-types';
import { formatDate, formatDateTime, formatTime, plural } from '../../lib/format';
import { createUser, listUsers, resetUserPassword, revokeUserSessions, updateUser } from './api';
import { describeUsersError, userStatus } from './messages';
import type { CreateUserInput, UpdateUserInput, UserSummary } from './types';
import { ResetPasswordDialog, SignOutEverywhereDialog, UserFormDialog } from './UserDialogs';
import { UserPermissionsDialog } from './UserPermissionsDialog';
import { DevicesDialog } from './DevicesDialog';

type Status = 'loading' | 'live' | 'error';

type DialogState =
  | { kind: 'create' }
  | { kind: 'edit'; user: UserSummary }
  | { kind: 'reset'; user: UserSummary }
  | { kind: 'revoke'; user: UserSummary }
  | { kind: 'devices'; user: UserSummary }
  | { kind: 'permissions'; user: UserSummary };

/** Users table columns (screenId 'admin-users'). Name and Actions can never be hidden. */
export const USER_COLUMNS: readonly ColumnDef[] = [
  { id: 'name', label: 'Name', required: true, minWidth: 180 },
  // The smallest widths together fit a 1280 px screen (1158 px for the table): a username and "Department screen" stay whole.
  { id: 'username', label: 'Username', minWidth: 140, defaultWidth: 150 },
  { id: 'role', label: 'Role', minWidth: 165, defaultWidth: 230 },
  { id: 'status', label: 'Status', minWidth: 150, defaultWidth: 250 },
  { id: 'last_login', label: 'Last login', minWidth: 130, defaultWidth: 160 },
  // Review fix M-1 (pos-2-contract 20): 560 px holds all five buttons in one line; on a narrower screen the column
  // shrinks (to 340) and the buttons wrap to a second line inside the cell, never under the Last login cell.
  { id: 'actions', label: 'Actions', required: true, minWidth: 340, defaultWidth: 560, align: 'right', resizable: false },
];

/** Users screen (Identity 1A, `/admin/users`). Needs `users.manage` (Owner only); others see the no-access state and no API call is made. */
export function UsersPage() {
  const user = useCurrentUser();
  // users.manage is Owner only (ADR-0015).
  if (!can(user, 'users.manage')) {
    return <NoAccessState title="You don't have access to Users" who="an Owner" />;
  }
  return <UsersContent currentUserId={user.id} />;
}

function UsersContent({ currentUserId }: { currentUserId: string }) {
  const toast = useToast();
  const settings = useTableSettings('admin-users', USER_COLUMNS);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [dialog, setDialog] = useState<DialogState | null>(null);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const list = await listUsers();
        if (ignore) return;
        setUsers(list);
        setStatus('live');
      } catch (error) {
        if (ignore) return;
        setLoadError(describeUsersError(error));
        setStatus('error');
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  const closeDialog = () => setDialog(null);

  async function handleCreate(input: CreateUserInput) {
    const created = await createUser(input);
    toast.success({
      title: 'User added',
      detail: `${created.display_name} (${created.username}) · ${roleNameOf(created)}. They must change the temporary password when they first sign in.`,
    });
    closeDialog();
    reload();
  }

  async function handleUpdate(target: UserSummary, patch: UpdateUserInput) {
    const updated = await updateUser(target.id, patch);
    const changes: string[] = [];
    if (patch.display_name !== undefined) changes.push(`name → ${updated.display_name}`);
    const roleChanged = patch.role !== undefined || patch.custom_role_id !== undefined;
    if (roleChanged) changes.push(`${roleNameOf(target)} → ${roleNameOf(updated)}`);
    if (patch.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
    if (patch.kitchen_location_id && updated.kitchen_location) changes.push(`kitchen → ${updated.kitchen_location.name}`);
    if (patch.pos_department_id && updated.pos_department) changes.push(`department → ${updated.pos_department.name}`);
    // The backend clears a user's personal Allow / Block settings when the role changes (Identity 1B),
    // also between two roles with the same base (Mahir 7.1 R-4).
    const cleared = roleChanged ? '. Personal Allow / Block permission settings were cleared' : '';
    toast.success({ title: 'User updated', detail: `${target.display_name} · ${changes.join(' · ')}${cleared}` });
    closeDialog();
    reload();
  }

  async function handleReset(target: UserSummary, temporaryPassword: string) {
    await resetUserPassword(target.id, temporaryPassword);
    toast.success({
      title: 'Password reset',
      detail: `${target.display_name} must change the temporary password at the next sign-in.`,
    });
    closeDialog();
    reload();
  }

  async function handleRevoke(target: UserSummary) {
    await revokeUserSessions(target.id);
    toast.success({ title: 'Signed out everywhere', detail: `${target.display_name} must sign in again.` });
    closeDialog();
    reload();
  }

  const inactive = users.filter(user => !user.active).length;
  const countText = `${plural(users.length, 'user', 'users')}${inactive ? ` · ${inactive} inactive` : ''}`;
  const show = settings.isVisible;

  let body;
  if (status === 'loading') {
    body = <LoadingState label="Loading users…" rows={5} />;
  } else if (status === 'error') {
    body = <ErrorState title="Couldn't load users" message={loadError} onRetry={reload} />;
  } else if (users.length === 0) {
    body = (
      <EmptyState
        icon={<UsersIcon />}
        title="No users yet"
        message="Add the people who use the ERP and give each one a role."
        action={<Button onClick={() => setDialog({ kind: 'create' })}>Add user</Button>}
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Users" maxHeight="calc(100vh - 300px)">
        {users.map(user => {
          const state = userStatus(user);
          const isSelf = user.id === currentUserId;
          return (
            <DataRow key={user.id}>
              {show('name') ? (
                <DataCell className="text-[13.5px]! font-semibold">
                  {user.display_name}
                  {isSelf ? <span className="ml-1.5 text-xs font-medium text-ink-muted">(you)</span> : null}
                </DataCell>
              ) : null}
              {show('username') ? <DataCell>{user.username}</DataCell> : null}
              {show('role') ? (
                <DataCell>
                  {/* The kitchen / department on its own line under the role, so a narrow column never hides it (MINOR-1). */}
                  <span className="flex min-w-0 flex-col items-start gap-0.5 py-1">
                    <Badge className="max-w-full">
                      <span className="truncate" title={roleNameOf(user)}>
                        {roleNameOf(user)}
                      </span>
                    </Badge>
                    {user.custom_role ? (
                      // Mahir 7.1: the kind of login of a custom role.
                      <span className="block max-w-full truncate text-xs text-ink-secondary">Based on {ROLE_LABELS[user.role]}</span>
                    ) : null}
                    {user.kitchen_location ? (
                      // ADR-0019 D-02: the kitchen a Kitchen user works in, under the role.
                      <span className="block max-w-full truncate text-xs text-ink-secondary" title={user.kitchen_location.name}>
                        {user.kitchen_location.name}
                      </span>
                    ) : null}
                    {user.pos_department ? (
                      // POS-2 11.5: the department of a Department screen login.
                      <span
                        className="block max-w-full truncate text-xs text-ink-secondary"
                        data-testid="user-department"
                        title={user.pos_department.name}
                      >
                        {user.pos_department.name}
                      </span>
                    ) : null}
                  </span>
                </DataCell>
              ) : null}
              {show('status') ? (
                <DataCell>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={state.tone} dot>
                      {state.label}
                    </Badge>
                    {user.active && user.must_change_password ? <Badge tone="info">Temporary password</Badge> : null}
                  </span>
                </DataCell>
              ) : null}
              {show('last_login') ? (
                // POS-2 re-check C-f (pos-3-contract 15): date and time on two lines, so the column fits at 1366 × 768
                // (one line "11 Dec 2026, 14:41" was cut to "11 Dec 2026, 14:…").
                <DataCell wrap>
                  {user.last_login_at ? (
                    <span className="flex flex-col py-1 leading-tight" title={formatDateTime(user.last_login_at)} data-testid="last-login">
                      <span className="whitespace-nowrap">{formatDate(user.last_login_at)}</span>
                      <span className="whitespace-nowrap text-xs text-ink-muted">{formatTime(user.last_login_at)}</span>
                    </span>
                  ) : (
                    <span className="text-ink-muted">Never</span>
                  )}
                </DataCell>
              ) : null}
              {show('actions') ? (
                <DataCell align="right" wrap>
                  <div className="flex flex-wrap justify-end gap-1.5 py-1 [&>*]:whitespace-nowrap" data-testid="user-actions">
                    <Button
                      size="xs"
                      variant="secondary"
                      aria-label={`Edit ${user.display_name}`}
                      onClick={() => setDialog({ kind: 'edit', user })}
                    >
                      Edit
                    </Button>
                    {user.role !== 'OWNER' ? (
                      // Owners always have every permission (409 OWNER_PERMISSIONS_FIXED), so only other roles get this.
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`Permissions of ${user.display_name}`}
                        onClick={() => setDialog({ kind: 'permissions', user })}
                      >
                        Permissions
                      </Button>
                    ) : null}
                    {isSelf ? (
                      // The server refuses a reset of your own account (409 CANNOT_RESET_SELF).
                      // aria-disabled (not disabled) keeps it focusable so the tooltip can explain why.
                      <Tooltip content="Use Change password in your user menu">
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={`Reset password for ${user.display_name}`}
                          aria-disabled="true"
                          onClick={event => event.preventDefault()}
                          className="cursor-not-allowed opacity-50 hover:bg-transparent"
                        >
                          Reset password
                        </Button>
                      </Tooltip>
                    ) : (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`Reset password for ${user.display_name}`}
                        onClick={() => setDialog({ kind: 'reset', user })}
                      >
                        Reset password
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Devices and logins of ${user.display_name}`}
                      onClick={() => setDialog({ kind: 'devices', user })}
                    >
                      Devices
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Sign out ${user.display_name} everywhere`}
                      onClick={() => setDialog({ kind: 'revoke', user })}
                    >
                      Sign out everywhere
                    </Button>
                  </div>
                </DataCell>
              ) : null}
            </DataRow>
          );
        })}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Users"
        description="People who can sign in, their roles, and their sessions. Users are never deleted — make them inactive instead."
        actions={<Button onClick={() => setDialog({ kind: 'create' })}>Add user</Button>}
      />

      <section aria-label="Users" className="rounded-card border border-line bg-canvas shadow-card">
        <DataTableToolbar
          start={<p className="text-[13px] text-ink-secondary">Only Owners can see and change this list.</p>}
          end={
            <>
              {status === 'live' ? <ResultCount>{countText}</ResultCount> : null}
              <ColumnsMenu settings={settings} />
              <DensityToggle settings={settings} />
            </>
          }
        />
        {body}
      </section>

      {dialog?.kind === 'create' || dialog?.kind === 'edit' ? (
        <UserFormDialog
          mode={dialog.kind}
          user={dialog.kind === 'edit' ? dialog.user : undefined}
          isSelf={dialog.kind === 'edit' && dialog.user.id === currentUserId}
          onCreate={handleCreate}
          onUpdate={patch => (dialog.kind === 'edit' ? handleUpdate(dialog.user, patch) : Promise.resolve())}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'reset' ? (
        <ResetPasswordDialog
          user={dialog.user}
          onReset={password => handleReset(dialog.user, password)}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'permissions' ? (
        <UserPermissionsDialog
          user={dialog.user}
          onSaved={result => {
            const allowed = result.overrides.filter(override => override.effect === 'GRANT').length;
            const blocked = result.overrides.length - allowed;
            toast.success({
              title: 'Permissions saved',
              detail: `${dialog.user.display_name}: ${allowed} allowed, ${blocked} blocked on top of the ${roleNameOf(dialog.user)} role. They see it on their next action.`,
            });
            closeDialog();
          }}
          onClose={closeDialog}
        />
      ) : null}
      {dialog?.kind === 'devices' ? <DevicesDialog user={dialog.user} onClose={closeDialog} /> : null}
      {dialog?.kind === 'revoke' ? (
        <SignOutEverywhereDialog
          user={dialog.user}
          isSelf={dialog.user.id === currentUserId}
          onConfirm={() => handleRevoke(dialog.user)}
          onClose={closeDialog}
        />
      ) : null}
    </div>
  );
}
