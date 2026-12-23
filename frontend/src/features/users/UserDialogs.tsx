import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button, Input, Modal, Select, type SelectOption } from '../../design-system/components';
import { CircleAlertIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { PASSWORD_MIN_LENGTH, ROLE_LABELS, ROLES, type Role } from '../../lib/auth-types';
import { getPermissionMatrix } from '../permissions/api';
import { describePermissionError } from '../permissions/messages';
import type { CustomRoleEntry } from '../permissions/types';
import { listLocations } from '../stock/api';
import type { StockLocation } from '../stock/types';
import { listStationDepartments } from './api';
import { describeUsersError, PASSWORD_TOO_SHORT_MESSAGE, validateTemporaryPassword } from './messages';
import {
  DISPLAY_NAME_MAX_LENGTH,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  USERNAME_PATTERN,
  type CreateUserInput,
  type UpdateUserInput,
  type UserSummary,
} from './types';

const ROLE_OPTIONS: SelectOption[] = ROLES.map(role => ({ value: role, label: ROLE_LABELS[role] }));

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

function DialogFormError({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-center gap-2 rounded-control border border-danger-50 bg-danger-50 px-3 py-2 text-sm font-medium text-danger-700"
    >
      <CircleAlertIcon className="h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}

/** The Owner types the temporary password (ADR-0014 Q-012); never prefilled. "Show" helps avoid typos. */
function TemporaryPasswordField({
  value,
  onChange,
  error,
  disabled,
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
  disabled: boolean;
  hint: string;
}) {
  const showId = useId();
  const [show, setShow] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        label="Temporary password"
        type={show ? 'text' : 'password'}
        value={value}
        onChange={event => onChange(event.target.value)}
        error={error}
        hint={hint}
        autoComplete="new-password"
        spellCheck={false}
        disabled={disabled}
      />
      <div className="flex items-center gap-2">
        <input
          id={showId}
          type="checkbox"
          checked={show}
          onChange={event => setShow(event.target.checked)}
          className="h-4 w-4 cursor-pointer rounded accent-action"
        />
        <label htmlFor={showId} className="cursor-pointer text-xs font-medium text-ink-secondary">
          Show password
        </label>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add user / Edit user
// ---------------------------------------------------------------------------

interface UserFieldErrors {
  username?: string;
  display_name?: string;
  role?: string;
  active?: string;
  temporary_password?: string;
  kitchen_location_id?: string;
  pos_department_id?: string;
}

const FIELD_NAMES = ['username', 'display_name', 'role', 'active', 'temporary_password', 'kitchen_location_id', 'pos_department_id'] as const;

/** POS-2 11.5: the hint under the Department select of a Department screen login. */
export const STATION_LOGIN_HINT =
  'One login per screen. It stays signed in until the screen signs out or an Owner ends it. Signing in with it on another device signs the first screen out.';

/** Mahir 7.1: the custom roles, offered after the built-in ones. */
type CustomRoleOptions = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; roles: CustomRoleEntry[] };

function useCustomRoles(needed: boolean): CustomRoleOptions {
  const [state, setState] = useState<CustomRoleOptions>({ status: 'loading' });
  useEffect(() => {
    if (!needed) return;
    let ignore = false;
    getPermissionMatrix()
      .then(matrix => {
        if (!ignore) setState({ status: 'live', roles: (matrix.role_list ?? []).filter(entry => entry.kind === 'CUSTOM') });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePermissionError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [needed]);
  return state;
}

type DepartmentOptions = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; departments: { id: string; name: string }[] };

/** POS-2 11.5: the active POS departments a Department screen can belong to, loaded when the role is Department screen. */
function useDepartmentOptions(needed: boolean): DepartmentOptions {
  const [state, setState] = useState<DepartmentOptions | null>(null);
  const shouldLoad = needed && state === null;
  useEffect(() => {
    if (!shouldLoad) return;
    let ignore = false;
    listStationDepartments()
      .then(departments => {
        if (!ignore) setState({ status: 'live', departments: [...departments].sort((a, b) => a.name.localeCompare(b.name)) });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeUsersError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [shouldLoad]);
  return state ?? { status: 'loading' };
}

/** ADR-0019 D-02: the active KITCHEN locations a Kitchen user can be linked to, loaded when the role is Kitchen. */
type KitchenOptions = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; kitchens: StockLocation[] };

function useKitchenOptions(needed: boolean): KitchenOptions {
  const [state, setState] = useState<KitchenOptions | null>(null);
  const shouldLoad = needed && state === null;
  useEffect(() => {
    if (!shouldLoad) return;
    let ignore = false;
    listLocations()
      .then(locations => {
        if (ignore) return;
        const kitchens = locations
          .filter(location => location.location_type === 'KITCHEN' && location.active)
          .sort((a, b) => a.name.localeCompare(b.name));
        setState({ status: 'live', kitchens });
      })
      .catch((error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describeUsersError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [shouldLoad]);
  return state ?? { status: 'loading' };
}

function mapUserFormError(error: unknown): { fields: UserFieldErrors; form?: string } {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'USERNAME_TAKEN':
        return { fields: { username: 'This username is already taken. Choose another one.' } };
      case 'PASSWORD_TOO_SHORT':
        return { fields: { temporary_password: PASSWORD_TOO_SHORT_MESSAGE } };
      case 'LAST_OWNER':
        return {
          fields: {},
          form: 'This change would leave no active Owner. Make another user an active Owner first.',
        };
      case 'KITCHEN_LOCATION_REQUIRED':
        return { fields: { kitchen_location_id: 'Choose the kitchen this user works in.' } };
      case 'KITCHEN_LOCATION_INVALID':
        return { fields: { kitchen_location_id: 'Choose a Kitchen location of this branch.' } };
      case 'LOCATION_INACTIVE':
        return { fields: { kitchen_location_id: 'This kitchen is inactive. Choose an active kitchen.' } };
      case 'KITCHEN_LOCATION_NOT_ALLOWED':
        return { fields: {}, form: 'Only a Kitchen user is linked to a kitchen.' };
      case 'STATION_DEPARTMENT_REQUIRED':
        return { fields: { pos_department_id: 'Choose the department whose tickets this screen shows.' } };
      case 'STATION_DEPARTMENT_INVALID':
        return { fields: { pos_department_id: 'Choose an active department of this branch (POS setup → Departments).' } };
      case 'ROLE_INACTIVE':
        return { fields: { role: 'This role is switched off. Choose an active role.' } };
      case 'ROLE_NOT_FOUND':
        return { fields: { role: 'This role no longer exists. Choose another one.' } };
      case 'CANNOT_CHANGE_SELF':
        return {
          fields: {},
          form: "You can't change your own role or make yourself inactive. Another Owner has to do it.",
        };
      case 'VALIDATION_ERROR': {
        const fields: UserFieldErrors = {};
        for (const issue of error.issues ?? []) {
          const field = issue.path[0];
          const known = FIELD_NAMES.find(name => name === field);
          if (known) fields[known] = issue.message;
        }
        if (Object.keys(fields).length > 0) return { fields };
        return { fields: {}, form: error.message };
      }
    }
  }
  return { fields: {}, form: describeUsersError(error) };
}

interface UserFormDialogProps {
  mode: 'create' | 'edit';
  /** The user being edited (edit mode). */
  user?: UserSummary | undefined;
  /** The signed-in Owner is editing their own account: role and active cannot change (CANNOT_CHANGE_SELF). */
  isSelf?: boolean;
  onCreate: (input: CreateUserInput) => Promise<void>;
  onUpdate: (patch: UpdateUserInput) => Promise<void>;
  onClose: () => void;
}

export function UserFormDialog({ mode, user, isSelf = false, onCreate, onUpdate, onClose }: UserFormDialogProps) {
  const activeId = useId();
  const [username, setUsername] = useState(user?.username ?? '');
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  // Mahir 7.1: a built-in role code or the id of a custom role. `role` is the kind of login: the base of a custom role.
  const savedChoice = user ? (user.custom_role?.id ?? user.role) : '';
  const [roleChoice, setRoleChoice] = useState<string>(savedChoice);
  const customRoles = useCustomRoles(!isSelf);
  const customRole = customRoles.status === 'live' ? customRoles.roles.find(entry => entry.key === roleChoice) : undefined;
  let role: Role | '' = '';
  if (isRole(roleChoice)) role = roleChoice;
  else if (customRole) role = customRole.base_role;
  else if (user && roleChoice === savedChoice) role = user.role;
  const isCustomChoice = roleChoice !== '' && !isRole(roleChoice);
  const [active, setActive] = useState(user?.active ?? true);
  const [kitchenId, setKitchenId] = useState(user?.kitchen_location?.id ?? '');
  const kitchenOptions = useKitchenOptions(role === 'KITCHEN');
  const [departmentId, setDepartmentId] = useState(user?.pos_department?.id ?? '');
  const departmentOptions = useDepartmentOptions(role === 'STATION');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<UserFieldErrors>({});
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  function validate(): UserFieldErrors {
    const next: UserFieldErrors = {};
    if (mode === 'create') {
      const name = username.trim();
      if (!name) next.username = 'Enter a username.';
      else if (name.length < USERNAME_MIN_LENGTH || name.length > USERNAME_MAX_LENGTH) {
        next.username = `Use ${USERNAME_MIN_LENGTH} to ${USERNAME_MAX_LENGTH} characters.`;
      } else if (!USERNAME_PATTERN.test(name)) {
        next.username = 'Use only letters, digits, dot (.), underscore (_) or hyphen (-).';
      }
      const passwordError = validateTemporaryPassword(password);
      if (passwordError) next.temporary_password = passwordError;
    }
    const display = displayName.trim();
    if (!display) next.display_name = 'Enter the name.';
    else if (display.length > DISPLAY_NAME_MAX_LENGTH) next.display_name = `Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`;
    if (!role) next.role = 'Choose a role.';
    if (role === 'KITCHEN' && !kitchenId) next.kitchen_location_id = 'Choose the kitchen this user works in.';
    if (role === 'STATION' && !departmentId) next.pos_department_id = 'Choose the department whose tickets this screen shows.';
    return next;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const clientErrors = validate();
    setErrors(clientErrors);
    setFormError(undefined);
    if (Object.keys(clientErrors).length > 0 || !role) return;

    let patch: UpdateUserInput = {};
    if (mode === 'edit' && user) {
      const display = displayName.trim();
      if (display !== user.display_name) patch = { ...patch, display_name: display };
      if (!isSelf && roleChoice !== savedChoice) {
        patch = isCustomChoice ? { ...patch, custom_role_id: roleChoice } : { ...patch, role, ...(user.custom_role ? { custom_role_id: null } : {}) };
      }
      if (!isSelf && active !== user.active) patch = { ...patch, active };
      if (role === 'KITCHEN' && kitchenId !== (user.kitchen_location?.id ?? '')) patch = { ...patch, kitchen_location_id: kitchenId };
      // POS-2 5.4: sent when the department changes, and with a change of role to Department screen.
      if (role === 'STATION' && (departmentId !== (user.pos_department?.id ?? '') || role !== user.role)) {
        patch = { ...patch, pos_department_id: departmentId };
      }
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'create') {
        await onCreate({
          username: username.trim(),
          display_name: displayName.trim(),
          ...(isCustomChoice ? { custom_role_id: roleChoice } : { role }),
          ...(role === 'KITCHEN' ? { kitchen_location_id: kitchenId } : {}),
          ...(role === 'STATION' ? { pos_department_id: departmentId } : {}),
          temporary_password: password,
        });
      } else {
        await onUpdate(patch);
      }
    } catch (error) {
      const mapped = mapUserFormError(error);
      setErrors(mapped.fields);
      setFormError(mapped.form);
      setSubmitting(false);
    }
  }

  const dirty =
    mode === 'create'
      ? username !== '' || displayName.trim() !== '' || role !== '' || password !== '' || kitchenId !== '' || departmentId !== ''
      : displayName.trim() !== (user?.display_name ?? '') ||
        roleChoice !== savedChoice ||
        active !== user?.active ||
        (role === 'KITCHEN' && kitchenId !== (user?.kitchen_location?.id ?? '')) ||
        (role === 'STATION' && departmentId !== (user?.pos_department?.id ?? ''));

  const roleOptions: SelectOption[] = [...ROLE_OPTIONS];
  if (customRoles.status === 'live') {
    roleOptions.push(
      ...customRoles.roles
        .filter(entry => entry.active)
        .map(entry => ({ value: entry.key, label: `${entry.name} (based on ${ROLE_LABELS[entry.base_role]})` })),
    );
  }
  const currentCustom = user?.custom_role;
  if (currentCustom && !roleOptions.some(option => option.value === currentCustom.id)) {
    // Kept visible until changed: the list is still loading, or the role is switched off (an inactive person may keep it).
    roleOptions.push({ value: currentCustom.id, label: customRoles.status === 'live' ? `${currentCustom.name} (switched off)` : currentCustom.name });
  }

  let departmentSelectOptions: SelectOption[] = [];
  if (departmentOptions.status === 'live') {
    departmentSelectOptions = departmentOptions.departments.map(department => ({ value: department.id, label: department.name }));
    const current = user?.pos_department;
    if (current && !departmentSelectOptions.some(option => option.value === current.id)) {
      departmentSelectOptions = [{ value: current.id, label: `${current.name} (off)` }, ...departmentSelectOptions];
    }
  }
  let departmentHint = STATION_LOGIN_HINT;
  if (departmentOptions.status === 'loading') departmentHint = 'Loading departments…';
  else if (departmentOptions.status === 'error') departmentHint = `Couldn't load the departments: ${departmentOptions.message}`;
  else if (departmentOptions.status === 'live' && departmentOptions.departments.length === 0) {
    departmentHint = 'There is no active department yet. Add one under POS setup → Departments first.';
  }
  // POS-2 5.2 / 11.5: a role or department change of a Department screen ends its sessions.
  const stationChange =
    mode === 'edit' && user && (role !== user.role || (role === 'STATION' && departmentId !== (user.pos_department?.id ?? '')))
      ? user.role === 'STATION'
        ? 'Its screen will be signed out.'
        : role === 'STATION'
          ? 'This user will be signed out everywhere.'
          : null
      : null;

  let kitchenSelectOptions: SelectOption[] = [];
  if (kitchenOptions.status === 'live') {
    kitchenSelectOptions = kitchenOptions.kitchens.map(kitchen => ({ value: kitchen.id, label: kitchen.name }));
    // A Kitchen user linked to a kitchen that is no longer active keeps it visible until moved.
    const current = user?.kitchen_location;
    if (current && !kitchenSelectOptions.some(option => option.value === current.id)) {
      kitchenSelectOptions = [{ value: current.id, label: `${current.name} (inactive)` }, ...kitchenSelectOptions];
    }
  }
  let kitchenHint = 'A Kitchen user sees and receives only the transfers to this kitchen and its freezers.';
  if (kitchenOptions.status === 'loading') kitchenHint = 'Loading kitchens…';
  else if (kitchenOptions.status === 'error') kitchenHint = `Couldn't load the kitchens: ${kitchenOptions.message}`;
  else if (kitchenOptions.status === 'live' && kitchenOptions.kitchens.length === 0) {
    kitchenHint = 'There is no active Kitchen location yet. Add one under Stock → Stock Locations first.';
  }

  return (
    <Modal
      open
      size="small"
      title={mode === 'create' ? 'Add user' : `Edit ${user?.display_name ?? 'user'}`}
      onClose={onClose}
      dismissible={!submitting}
      dirty={dirty}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="user-form" loading={submitting}>
            {mode === 'create' ? 'Add user' : 'Save'}
          </Button>
        </>
      )}
    >
      <form id="user-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}

        {mode === 'create' ? (
          <Input
            label="Username"
            value={username}
            onChange={event => setUsername(event.target.value)}
            error={errors.username}
            hint={`Used to sign in. ${USERNAME_MIN_LENGTH}–${USERNAME_MAX_LENGTH} letters, digits, dot, underscore or hyphen.`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={submitting}
          />
        ) : (
          <Input label="Username" value={user?.username ?? ''} readOnly disabled hint="Cannot be changed." />
        )}

        <Input
          label="Display name"
          value={displayName}
          onChange={event => setDisplayName(event.target.value)}
          error={errors.display_name}
          hint="Shown in the header and in this list."
          autoComplete="off"
          maxLength={DISPLAY_NAME_MAX_LENGTH + 20}
          disabled={submitting}
        />

        <Select
          label="Role"
          placeholder="Choose a role"
          options={roleOptions}
          value={roleChoice}
          onChange={event => setRoleChoice(event.target.value)}
          error={errors.role}
          hint={
            isSelf
              ? "You can't change your own role."
              : customRoles.status === 'error'
                ? `Couldn't load the custom roles: ${customRoles.message}`
                : undefined
          }
          disabled={submitting || isSelf}
        />

        {role === 'KITCHEN' ? (
          <Select
            label="Kitchen"
            required
            placeholder={kitchenOptions.status === 'loading' ? 'Loading kitchens…' : 'Choose a kitchen'}
            options={kitchenSelectOptions}
            value={kitchenSelectOptions.some(option => option.value === kitchenId) ? kitchenId : ''}
            onChange={event => setKitchenId(event.target.value)}
            error={errors.kitchen_location_id}
            hint={kitchenHint}
            disabled={submitting || kitchenOptions.status !== 'live'}
          />
        ) : null}

        {role === 'STATION' ? (
          <Select
            label="Department"
            required
            placeholder={departmentOptions.status === 'loading' ? 'Loading departments…' : 'Choose a department'}
            options={departmentSelectOptions}
            value={departmentSelectOptions.some(option => option.value === departmentId) ? departmentId : ''}
            onChange={event => setDepartmentId(event.target.value)}
            error={errors.pos_department_id}
            hint={departmentHint}
            disabled={submitting || departmentOptions.status !== 'live'}
          />
        ) : null}

        {stationChange ? (
          <p role="status" className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700" data-testid="station-change-warning">
            {stationChange}
          </p>
        ) : null}

        {mode === 'edit' ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <input
                id={activeId}
                type="checkbox"
                checked={active}
                onChange={event => setActive(event.target.checked)}
                disabled={submitting || isSelf}
                aria-describedby={`${activeId}-hint`}
                className="h-4 w-4 cursor-pointer rounded accent-action disabled:cursor-not-allowed"
              />
              <label htmlFor={activeId} className="text-[13px] font-semibold text-ink">
                Active
              </label>
            </div>
            <p id={`${activeId}-hint`} className="text-[11px] text-ink-muted">
              {isSelf
                ? "You can't make yourself inactive."
                : 'An inactive user cannot sign in. Making a user inactive signs them out everywhere at once.'}
            </p>
            {errors.active ? (
              <p role="alert" className="text-xs font-medium text-danger-600">
                {errors.active}
              </p>
            ) : null}
          </div>
        ) : (
          <TemporaryPasswordField
            value={password}
            onChange={setPassword}
            error={errors.temporary_password}
            disabled={submitting}
            hint={`At least ${PASSWORD_MIN_LENGTH} characters. Give it to the user — they must change it when they first sign in.`}
          />
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Reset password
// ---------------------------------------------------------------------------

export function ResetPasswordDialog({
  user,
  onReset,
  onClose,
}: {
  user: UserSummary;
  onReset: (temporaryPassword: string) => Promise<void>;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const clientError = validateTemporaryPassword(password);
    setError(clientError);
    setFormError(undefined);
    if (clientError) return;
    setSubmitting(true);
    try {
      await onReset(password);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PASSWORD_TOO_SHORT') setError(PASSWORD_TOO_SHORT_MESSAGE);
      else if (err instanceof ApiError && err.code === 'CANNOT_RESET_SELF') {
        setFormError("You can't reset your own password here. Use Change password in your user menu.");
      }
      else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.issues?.[0]?.path[0] === 'temporary_password') {
        setError(err.issues[0].message);
      } else setFormError(describeUsersError(err));
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Reset password for ${user.display_name}`}
      onClose={onClose}
      dismissible={!submitting}
      dirty={password !== ''}
      footer={({ requestClose }) => (
        <>
          <Button variant="secondary" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form="reset-password-form" loading={submitting}>
            Reset password
          </Button>
        </>
      )}
    >
      <form id="reset-password-form" noValidate onSubmit={event => void handleSubmit(event)} className="flex flex-col gap-4">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        <p className="text-[13.5px] text-ink-secondary">
          Type a temporary password for <span className="font-semibold text-ink">{user.display_name}</span> ({user.username}).
          They must change it the next time they sign in. Resetting also unlocks the account and signs them out
          everywhere.
        </p>
        <TemporaryPasswordField
          value={password}
          onChange={setPassword}
          error={error}
          disabled={submitting}
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. Give it to the user yourself.`}
        />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Sign out everywhere
// ---------------------------------------------------------------------------

export function SignOutEverywhereDialog({
  user,
  isSelf,
  onConfirm,
  onClose,
}: {
  user: UserSummary;
  isSelf: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [formError, setFormError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  async function confirm() {
    setSubmitting(true);
    setFormError(undefined);
    try {
      await onConfirm();
    } catch (error) {
      setFormError(describeUsersError(error));
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      size="small"
      title={`Sign out ${user.display_name} everywhere?`}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void confirm()} loading={submitting}>
            Sign out everywhere
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {formError ? <DialogFormError>{formError}</DialogFormError> : null}
        <p className="text-[13.5px] text-ink-secondary">
          Every device where <span className="font-semibold text-ink">{user.display_name}</span> is signed in is signed
          out now. The account stays active and they can sign in again with their password.
        </p>
        {isSelf ? (
          <p className="text-[13.5px] font-medium text-warning-700">
            This is your own account: this browser is signed out too, and you will need to sign in again.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
