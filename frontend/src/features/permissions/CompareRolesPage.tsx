import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  useToast,
} from '../../design-system/components';
import {
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  ResultCount,
  useTableSettings,
  type ColumnDef,
} from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { LeaveDialog, useLeaveGuard } from '../../lib/leave-guard';
import { ROLE_LABELS, type PermissionCode } from '../../lib/auth-types';
import { getPermissionMatrix, putRolePermissions } from './api';
import { describePermissionError, isRoleChanged } from './messages';
import { BackLink, RoleSaveError } from './parts';
import { RECEIVE_EXCESS, sameSet, withTicks } from './requires';
import {
  blockedFor,
  EDITABLE_ROLES,
  groupCatalog,
  OWNER_MANAGER_ONLY_CODES,
  OWNER_MANAGER_ONLY_HINT,
  ownerManagerOnlyBlocks,
  STATION_KDS_ONLY_HINT,
  type EditableRole,
  type PermissionInfo,
  type PermissionMatrix,
} from './types';

type Draft = Record<EditableRole, ReadonlySet<PermissionCode>>;

const columnLabel = (entry: { name: string; active: boolean }) => (entry.active ? entry.name : `${entry.name} (switched off)`);
/** Wide enough for the capitals of the heading; a very long name is cut. */
const columnWidth = (label: string) => Math.min(360, Math.max(170, 56 + label.length * 10));

const COLUMNS: readonly ColumnDef[] = [
  { id: 'permission', label: 'Permission', required: true, minWidth: 260 },
  { id: 'OWNER', label: 'Owner', required: true, minWidth: 110, defaultWidth: 130, resizable: false },
  { id: 'MANAGER', label: 'Manager', required: true, minWidth: 120, defaultWidth: 150, resizable: false },
  { id: 'STORE_KEEPER', label: 'Store Keeper', required: true, minWidth: 130, defaultWidth: 160, resizable: false },
  { id: 'KITCHEN', label: 'Kitchen', required: true, minWidth: 110, defaultWidth: 140, resizable: false },
  // POS-2 11.5: two new columns.
  { id: 'CASHIER', label: 'Cashier', required: true, minWidth: 110, defaultWidth: 140, resizable: false },
  // Mahir 4.4 (contract 6).
  { id: 'ACCOUNTANT', label: 'Accountant', required: true, minWidth: 120, defaultWidth: 140, resizable: false },
  { id: 'STATION', label: 'Department screen', required: true, minWidth: 190, defaultWidth: 190, resizable: false },
];

const EMPTY_DRAFT: Draft = {
  MANAGER: new Set(), STORE_KEEPER: new Set(), KITCHEN: new Set(), CASHIER: new Set(), ACCOUNTANT: new Set(), STATION: new Set(),
};

function draftFrom(matrix: PermissionMatrix): Draft {
  return {
    MANAGER: new Set(matrix.roles.MANAGER),
    STORE_KEEPER: new Set(matrix.roles.STORE_KEEPER),
    KITCHEN: new Set(matrix.roles.KITCHEN ?? []),
    CASHIER: new Set(matrix.roles.CASHIER ?? []),
    ACCOUNTANT: new Set(matrix.roles.ACCOUNTANT ?? []),
    STATION: new Set(matrix.roles.STATION ?? []),
  };
}

/**
 * After a save: only the saved role takes the server's state. The others keep the state (and revision) this screen
 * was opened on, so a change someone else made to them is still noticed by the server (409 ROLE_CHANGED).
 */
function withSavedRole(held: PermissionMatrix, answer: PermissionMatrix, role: EditableRole): PermissionMatrix {
  const saved = answer.role_list?.find(entry => entry.key === role);
  return {
    ...held,
    roles: { ...held.roles, [role]: answer.roles[role] ?? [] },
    ...(held.role_list && saved ? { role_list: held.role_list.map(entry => (entry.key === role ? saved : entry)) } : {}),
  };
}

/** Plain checkbox with an accessible name and an optional "some ticked" state. */
function MatrixCheckbox({
  label,
  checked,
  indeterminate = false,
  disabled = false,
  changed = false,
  hint,
  onChange,
}: {
  label: string;
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  changed?: boolean;
  /** Why the box cannot be ticked (shown on hover, read by screen readers). */
  hint?: string;
  onChange?: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <span className="inline-flex items-center gap-1.5">
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        title={hint}
        {...(hint ? { 'aria-description': hint } : {})}
        checked={checked}
        disabled={disabled}
        onChange={event => onChange?.(event.target.checked)}
        className="h-4 w-4 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60"
      />
      {changed ? (
        <span className="text-[11px] font-semibold text-warning-700" aria-hidden="true">
          changed
        </span>
      ) : null}
    </span>
  );
}

/**
 * Roles & permissions → Compare all roles (`/admin/permissions/compare`, Identity 1B; moved here by Mahir 7.1): the
 * built-in roles side by side and editable, custom roles as read-only columns. Needs `users.manage` (Owner only).
 */
export function CompareRolesPage() {
  const can = useCan();
  if (!can('users.manage')) {
    return <NoAccessState title="You don't have access to Roles & permissions" who="an Owner" />;
  }
  return <MatrixContent />;
}

function MatrixContent() {
  const toast = useToast();
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [matrix, setMatrix] = useState<PermissionMatrix | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  /** Someone else changed a role: only loading it again helps, saving would be refused again. */
  const [conflict, setConflict] = useState(false);

  const customRoles = useMemo(() => (matrix?.role_list ?? []).filter(entry => entry.kind === 'CUSTOM'), [matrix]);
  const columns = useMemo(() => [...COLUMNS, ...customRoles.map((entry): ColumnDef => (
    { id: entry.key, label: columnLabel(entry), required: true, minWidth: columnWidth(columnLabel(entry)), defaultWidth: columnWidth(columnLabel(entry)), resizable: false }
  ))], [customRoles]);
  const settings = useTableSettings('admin-permissions', columns);

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus('loading');
      try {
        const result = await getPermissionMatrix();
        if (ignore) return;
        setMatrix(result);
        setDraft(draftFrom(result));
        setSaveError(undefined);
        setConflict(false);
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

  const catalog = useMemo(() => matrix?.catalog ?? [], [matrix]);
  const groups = useMemo(() => groupCatalog(catalog), [catalog]);
  const saved = useMemo(() => (matrix ? draftFrom(matrix) : null), [matrix]);
  const changedRoles = saved ? EDITABLE_ROLES.filter(role => !sameSet(draft[role], saved[role])) : [];
  const changeCount = saved
    ? EDITABLE_ROLES.reduce(
        (count, role) =>
          count + catalog.filter(item => draft[role].has(item.code) !== saved[role].has(item.code)).length,
        0,
      )
    : 0;
  const dirty = changedRoles.length > 0;

  // Unsaved-changes guard (shared, lib/leave-guard): in-app navigation asks first; a reload or tab close gets the browser's prompt.
  const leaveGuard = useLeaveGuard(dirty);

  function setCodes(role: EditableRole, codes: readonly PermissionCode[], checked: boolean) {
    setDraft(current => ({ ...current, [role]: withTicks(role, current[role], codes, checked, catalog) }));
  }

  function discard() {
    if (saved) setDraft(saved);
    setSaveError(undefined);
  }

  async function save() {
    if (!saved || !dirty) return;
    setSaving(true);
    setSaveError(undefined);
    const summary: string[] = [];
    try {
      for (const role of changedRoles) {
        // The complete new list for the role, in catalog order.
        const list = catalog.filter(item => draft[role].has(item.code)).map(item => item.code);
        const added = list.filter(code => !saved[role].has(code)).length;
        const removed = [...saved[role]].filter(code => !draft[role].has(code)).length;
        try {
          const result = await putRolePermissions(role, list, matrix?.role_list?.find(entry => entry.key === role)?.revision);
          setMatrix(held => (held ? withSavedRole(held, result, role) : result));
        } catch (error) {
          setConflict(isRoleChanged(error));
          setSaveError(`Couldn't save the ${ROLE_LABELS[role]} permissions: ${describePermissionError(error, catalog)}`);
          return;
        }
        summary.push(`${ROLE_LABELS[role]}: ${added} added, ${removed} removed`);
      }
      toast.success({
        title: 'Permissions saved',
        detail: `${summary.join(' · ')}. People see the change on their next action.`,
      });
    } finally {
      setSaving(false);
    }
  }

  const show = settings.isVisible;

  function permissionRow(item: PermissionInfo) {
    return (
      <DataRow key={item.code} data-testid={`permission-row-${item.code}`}>
        {show('permission') ? (
          <DataCell wrap>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
              <span className="font-medium">{item.label}</span>
              <span className="shrink-0 font-mono text-[11px] text-ink-muted">{item.code}</span>
              {item.owner_only ? (
                <Badge tone="warning" className="shrink-0">
                  Owner only
                </Badge>
              ) : null}
              {OWNER_MANAGER_ONLY_CODES.has(item.code) ? (
                <Badge tone="warning" className="shrink-0">
                  {OWNER_MANAGER_ONLY_HINT}
                </Badge>
              ) : null}
              {item.code === RECEIVE_EXCESS ? (
                <span className="shrink-0 text-[11px] text-ink-muted" data-testid="receive-excess-kitchen-hint">
                  Not meant for Kitchen users
                </span>
              ) : null}
            </span>
          </DataCell>
        ) : null}
        <DataCell>
          <MatrixCheckbox label={`${item.label} — Owner`} checked disabled />
        </DataCell>
        {EDITABLE_ROLES.map(role => {
          const blocked = blockedFor(role, item);
          return (
            <DataCell key={role}>
              <MatrixCheckbox
                label={`${item.label} — ${ROLE_LABELS[role]}`}
                checked={!blocked && draft[role].has(item.code)}
                disabled={blocked || saving}
                changed={!!saved && draft[role].has(item.code) !== saved[role].has(item.code)}
                {...(ownerManagerOnlyBlocks(role, item.code) && !item.owner_only
                  ? { hint: OWNER_MANAGER_ONLY_HINT }
                  : role === 'STATION' && !item.owner_only && blocked ? { hint: STATION_KDS_ONLY_HINT } : {})}
                onChange={checked => setCodes(role, [item.code], checked)}
              />
            </DataCell>
          );
        })}
        {customRoles.map(role => (
          <DataCell key={role.key}>
            <MatrixCheckbox label={`${item.label} — ${role.name}`} checked={role.permissions.includes(item.code)} disabled />
          </DataCell>
        ))}
      </DataRow>
    );
  }

  let body;
  if (status === 'loading') body = <LoadingState label="Loading permissions…" rows={8} />;
  else if (status === 'error') {
    body = <ErrorState title="Couldn't load permissions" message={loadError} onRetry={() => setReloadToken(t => t + 1)} />;
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Permissions by role" maxHeight="calc(100vh - 300px)">
        {groups.map(({ group, items }) => {
          const grantableFor = (role: EditableRole) => items.filter(item => !blockedFor(role, item)).map(item => item.code);
          return [
            <DataRow key={`group-${group}`} className="bg-canvas-sunken hover:bg-canvas-sunken" data-testid={`group-${group}`}>
              <DataCell className="text-xs! font-semibold uppercase tracking-wide text-ink-secondary!">{group}</DataCell>
              <DataCell />
              {EDITABLE_ROLES.map(role => {
                const grantable = grantableFor(role);
                const ticked = grantable.filter(code => draft[role].has(code)).length;
                return (
                  <DataCell key={role}>
                    {grantable.length > 0 ? (
                      <MatrixCheckbox
                        label={`All ${group} permissions — ${ROLE_LABELS[role]}`}
                        checked={ticked === grantable.length}
                        indeterminate={ticked > 0 && ticked < grantable.length}
                        disabled={saving}
                        onChange={checked => setCodes(role, grantable, checked)}
                      />
                    ) : null}
                  </DataCell>
                );
              })}
              {customRoles.map(role => (
                <DataCell key={role.key} />
              ))}
            </DataRow>,
            ...items.map(permissionRow),
          ];
        })}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <BackLink to="/admin/permissions">Roles &amp; permissions</BackLink>
      <PageIntro
        title="Compare all roles"
        description="What each role may do, side by side. Owners always have every permission. Exceptions for one person are set under Users → Permissions."
        actions={
          <>
            <Button variant="secondary" onClick={discard} disabled={!dirty || saving}>
              Discard
            </Button>
            <Button onClick={() => void save()} disabled={!dirty || conflict} loading={saving}>
              Save changes
            </Button>
          </>
        }
      />

      <section aria-label="Compare all roles" className="rounded-card border border-line bg-canvas shadow-card">
        <DataTableToolbar
          start={
            <p className="text-[13px] text-ink-secondary">
              Tick what Managers, Store Keepers, Kitchen users, Cashiers, Accountants and Department screens may do. “Owner only” rows cannot be
              given to other roles.{customRoles.length > 0 ? ' Custom roles are shown to compare; change them from the list of roles.' : ''}
            </p>
          }
          end={
            status === 'live' ? (
              <ResultCount>
                {dirty ? `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}` : 'No unsaved changes'}
              </ResultCount>
            ) : null
          }
        />
        <p className="mx-4 mb-3 rounded-control bg-info-50 px-3.5 py-2 text-[12.5px] text-info-700" data-testid="requires-note">
          Some permissions need others: ticking one also ticks what it needs (for example, stock adjustments also tick
          balances, stock locations and items), and unticking one also unticks everything that needs it.
        </p>
        <p className="mx-4 mb-3 rounded-control bg-info-50 px-3.5 py-2 text-[12.5px] text-info-700" data-testid="kitchen-note">
          Kitchen users only ever see their own kitchen (and its freezers) in demands, transfers and stock. Other screens given
          to a Kitchen user, such as receipts or purchase orders, show the whole branch. “Receive more than was sent” is meant
          for the store and Managers, not for Kitchen users (an Owner may still give it). Ticking “Receive a transfer” for the
          Manager or Store Keeper also ticks “Receive more than was sent”; untick it if not wanted.
        </p>
        <p className="mx-4 mb-3 rounded-control bg-info-50 px-3.5 py-2 text-[12.5px] text-info-700" data-testid="station-note">
          {STATION_KDS_ONLY_HINT}: a Department screen is one login per kitchen screen and only ever sees its own
          department’s tickets. Cashiers start with the menu, the order permissions and starting / closing the day.
        </p>
        <p className="mx-4 mb-3 rounded-control bg-info-50 px-3.5 py-2 text-[12.5px] text-info-700" data-testid="count-note">
          Stock count is blind: counters do not see the system quantity. Someone who also has “Balances and movements” (stock.view) can
          still see balances on the stock screens, so do not give it to a counter who should count blind.
        </p>
        {saveError ? (
          <div className="mx-4 mb-3">
            <RoleSaveError message={saveError} onReload={conflict ? () => setReloadToken(t => t + 1) : undefined} />
          </div>
        ) : null}
        {body}
      </section>
      {/* P1 notifications (design 9): who is told is decided by these same permissions. */}
      <p className="text-[12.5px] leading-5 text-ink-secondary" data-testid="notifications-matrix-note">
        These permissions also decide who receives notifications: Approve demands → approval alerts; Send from demand →
        ready-to-send alerts; Minus stock → below-zero and excess alerts; Receive transfers (Kitchen) → arriving transfers;
        Finalise counts → counts to review.
      </p>

      <LeaveDialog
        guard={leaveGuard}
        message={`You have ${changeCount} unsaved permission ${changeCount === 1 ? 'change' : 'changes'}. If you leave now, they are lost.`}
      />
    </div>
  );
}
