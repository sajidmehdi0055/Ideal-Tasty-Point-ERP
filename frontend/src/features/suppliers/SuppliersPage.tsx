import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { upsertRow } from '../../lib/paging';
import {
  ActiveStatusBadge,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessState,
  PageIntro,
  SearchField,
  SummaryTiles,
  useToast,
  type SummaryTile,
} from '../../design-system/components';
import {
  ColumnsMenu,
  DataCell,
  DataRow,
  DataTable,
  DataTableToolbar,
  DensityToggle,
  ResultCount,
  useSlashFocus,
  useTableSettings,
  type ColumnDef,
} from '../../design-system/data-table';
import { LockIcon, TruckIcon } from '../../design-system/icons';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDate } from '../../lib/format';
import { byName, describeMasterError } from '../catalog-settings/shared';
import { createSupplier, listSuppliers, updateSupplier } from './api';
import { SupplierFormDialog } from './SupplierFormDialog';
import { SUPPLIER_TYPE_LABELS, type Supplier, type SupplierPatch } from './types';

type Status = 'loading' | 'live' | 'error';

/** Suppliers columns (screenId 'suppliers'). Supplier and Actions can never be hidden. */
export const SUPPLIER_COLUMNS: readonly ColumnDef[] = [
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 200 },
  { id: 'type', label: 'Type', minWidth: 90, defaultWidth: 110 },
  { id: 'contact', label: 'Contact', minWidth: 140, defaultWidth: 240 },
  { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 130 },
  { id: 'updated', label: 'Last changed', minWidth: 120, defaultWidth: 150 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 180, defaultWidth: 210, align: 'right', resizable: false },
];
export const SUPPLIER_COLUMNS_READ_ONLY: readonly ColumnDef[] = SUPPLIER_COLUMNS.filter(column => column.id !== 'actions');

interface Permissions {
  canManage: boolean;
  /** Changing active status: supplier.manage + supplier.deactivate (Owner only, ADR-0015). */
  canChangeActive: boolean;
}

/** Purchasing → Suppliers (S-03). Needs `supplier.view`; New/Edit `supplier.manage`; Activate/Deactivate `supplier.deactivate`. */
export function SuppliersPage() {
  const can = useCan();
  if (!can('supplier.view')) {
    return <NoAccessState title="You don't have access to Suppliers" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  const canManage = can('supplier.manage');
  return <SuppliersContent canManage={canManage} canChangeActive={canManage && can('supplier.deactivate')} />;
}

function tilesFor(suppliers: Supplier[]): SummaryTile[] {
  const active = suppliers.filter(supplier => supplier.active);
  const inactive = suppliers.length - active.length;
  const ofType = (type: Supplier['type']) => active.filter(supplier => supplier.type === type).length;
  return [
    { id: 'suppliers', label: 'Suppliers', value: suppliers.length, note: inactive ? `${inactive} inactive` : 'all active' },
    { id: 'cash', label: 'Cash suppliers', value: ofType('CASH'), note: 'active' },
    { id: 'credit', label: 'Credit suppliers', value: ofType('CREDIT'), note: 'active', tone: 'info' },
  ];
}

function SuppliersContent({ canManage, canChangeActive }: Permissions) {
  const toast = useToast();
  const settings = useTableSettings('suppliers', canManage ? SUPPLIER_COLUMNS : SUPPLIER_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; supplier: Supplier } | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const result = await listSuppliers();
        if (ignore) return;
        setSuppliers([...result].sort(byName));
        setStatus('live');
      } catch (err) {
        if (ignore) return;
        setError(describeMasterError(err));
        setStatus('error');
      }
    }
    void load();
    return () => {
      ignore = true;
    };
  }, [reloadToken]);

  const reload = () => setReloadToken(token => token + 1);
  /** ADR-0021 D-01.1: a save puts its own row (the server answer) in place; the list is not read again. */
  const putSupplier = (saved: Supplier) => setSuppliers(current => upsertRow(current, saved).sort(byName));
  const listed = useMemo(() => (showInactive ? suppliers : suppliers.filter(s => s.active)), [suppliers, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return listed;
    return listed.filter(s => s.name.toLowerCase().includes(query) || (s.contact ?? '').toLowerCase().includes(query));
  }, [listed, search]);
  const tiles = useMemo(() => tilesFor(suppliers), [suppliers]);

  async function handleSubmit(values: SupplierPatch) {
    if (dialog?.mode === 'edit') {
      const before = dialog.supplier;
      const updated = await updateSupplier(before.id, values);
      const changes: string[] = [];
      if (values.name !== undefined) changes.push(`${before.name} → ${updated.name}`);
      if (values.type !== undefined) changes.push(`${SUPPLIER_TYPE_LABELS[before.type]} → ${SUPPLIER_TYPE_LABELS[updated.type]}`);
      if (values.contact !== undefined) changes.push('contact changed');
      if (values.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
      toast.success({ title: 'Supplier updated', detail: `${updated.name} · ${changes.join(' · ')}` });
      putSupplier(updated);
    } else {
      const created = await createSupplier({
        name: values.name ?? '',
        type: values.type ?? 'CASH',
        ...(values.contact ? { contact: values.contact } : {}),
      });
      toast.success({ title: 'Supplier created', detail: `${created.name} · ${SUPPLIER_TYPE_LABELS[created.type]}` });
      putSupplier(created);
    }
    setDialog(null);
  }

  async function toggleActive(supplier: Supplier) {
    setTogglingId(supplier.id);
    setToggleError(undefined);
    try {
      const updated = await updateSupplier(supplier.id, { active: !supplier.active });
      toast.success(
        supplier.active
          ? { title: 'Supplier deactivated', detail: `${supplier.name} · Active → Inactive` }
          : { title: 'Supplier activated', detail: `${supplier.name} · Inactive → Active` },
      );
      putSupplier(updated);
    } catch (err) {
      setToggleError(`Couldn't ${supplier.active ? 'deactivate' : 'activate'} ${supplier.name}: ${describeMasterError(err)}`);
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const plural = (count: number) => `${count} ${count === 1 ? 'supplier' : 'suppliers'}`;
  const countText = searching ? `${shown.length} of ${plural(listed.length)}` : plural(listed.length);
  const show = settings.isVisible;

  let body: ReactNode = null;
  if (status === 'loading') body = <LoadingState label="Loading suppliers…" />;
  else if (status === 'error') body = <ErrorState title="Couldn't load suppliers" message={error} onRetry={reload} />;
  else if (shown.length === 0) {
    body = (
      <EmptyState
        icon={suppliers.length === 0 ? <TruckIcon /> : undefined}
        title={suppliers.length === 0 ? 'No suppliers yet' : searching ? 'No suppliers match your search' : 'No active suppliers'}
        message={
          suppliers.length === 0
            ? 'Add the traders you buy from, with Cash or Credit and a phone number.'
            : searching
              ? 'Search by supplier name or contact.'
              : 'Tick “Show inactive” to see the inactive suppliers.'
        }
        action={
          suppliers.length === 0 && canManage ? (
            <Button size="sm" onClick={openCreate}>
              New supplier
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Suppliers" maxHeight="calc(100vh - 400px)">
        {shown.map(supplier => (
          <DataRow key={supplier.id} className={supplier.active ? '' : 'opacity-60'}>
            {show('supplier') ? <DataCell className="text-[13.5px]! font-semibold">{supplier.name}</DataCell> : null}
            {show('type') ? (
              <DataCell>
                <Badge tone={supplier.type === 'CREDIT' ? 'info' : 'neutral'}>{SUPPLIER_TYPE_LABELS[supplier.type]}</Badge>
              </DataCell>
            ) : null}
            {show('contact') ? (
              <DataCell title={supplier.contact ?? undefined} className="text-ink-secondary">
                {supplier.contact?.trim() ? supplier.contact : <span className="text-ink-muted">—</span>}
              </DataCell>
            ) : null}
            {show('status') ? (
              <DataCell>
                <ActiveStatusBadge active={supplier.active} />
              </DataCell>
            ) : null}
            {show('updated') ? <DataCell className="text-ink-secondary">{formatDate(supplier.updated_at)}</DataCell> : null}
            {show('actions') && canManage ? (
              <DataCell align="right">
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="secondary"
                    aria-label={`Edit ${supplier.name}`}
                    onClick={() => setDialog({ mode: 'edit', supplier })}
                  >
                    Edit
                  </Button>
                  {canChangeActive ? (
                    <Button
                      size="xs"
                      variant={supplier.active ? 'danger-text' : 'ghost'}
                      aria-label={`${supplier.active ? 'Deactivate' : 'Activate'} ${supplier.name}`}
                      onClick={() => void toggleActive(supplier)}
                      disabled={togglingId === supplier.id}
                    >
                      {supplier.active ? 'Deactivate' : 'Activate'}
                    </Button>
                  ) : null}
                </div>
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  const inactiveCount = suppliers.filter(supplier => !supplier.active).length;

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Suppliers"
        description="Traders you buy from, Cash or Credit. One list shared by every branch. Suppliers are never deleted."
        actions={canManage ? <Button onClick={openCreate}>New supplier</Button> : undefined}
      />

      {status === 'live' ? <SummaryTiles tiles={tiles} ariaLabel="Supplier summary" /> : null}

      <section aria-label="Suppliers" className="rounded-card border border-line bg-canvas shadow-card">
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search suppliers by name or contact"
                placeholder="Search name or contact"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
              {canManage && !canChangeActive ? (
                <p className="flex items-center gap-1.5 text-xs text-ink-muted">
                  <LockIcon className="h-3.5 w-3.5 shrink-0" />
                  Only the Owner can activate or deactivate suppliers
                </p>
              ) : null}
            </>
          }
          end={
            <>
              {status === 'live' ? <ResultCount>{countText}</ResultCount> : null}
              <ColumnsMenu settings={settings} />
              <DensityToggle settings={settings} />
            </>
          }
        />
        {toggleError ? (
          <p role="alert" className="mx-4 mb-3 rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
            {toggleError}
          </p>
        ) : null}
        {body}
        {status === 'live' && suppliers.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">
            {plural(suppliers.length)} · {inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`}{' '}
            · sorted by name
          </p>
        ) : null}
      </section>

      {dialog ? (
        <SupplierFormDialog
          mode={dialog.mode}
          supplier={dialog.mode === 'edit' ? dialog.supplier : undefined}
          canChangeActive={canChangeActive}
          onSubmit={handleSubmit}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
