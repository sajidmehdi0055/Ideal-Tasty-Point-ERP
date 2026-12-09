import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { upsertRow } from '../../../lib/paging';
import {
  ActiveStatusBadge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  LoadingState,
  PageIntro,
  SearchField,
  useToast,
} from '../../../design-system/components';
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
} from '../../../design-system/data-table';
import { formatDate } from '../../../lib/format';
import { byName, describeMasterError } from '../shared';
import { createBrand, listBrands, updateBrand } from './api';
import { BrandFormDialog } from './BrandFormDialog';
import type { Brand, BrandPatch } from './types';

type Status = 'loading' | 'live' | 'error';

/** Brands columns (screenId 'brands'). Brand and Actions can never be hidden. */
export const BRAND_COLUMNS: readonly ColumnDef[] = [
  { id: 'brand', label: 'Brand', required: true, minWidth: 180 },
  { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 160 },
  { id: 'updated', label: 'Last changed', minWidth: 120, defaultWidth: 160 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 180, defaultWidth: 220, align: 'right', resizable: false },
];
/** Without `brand.manage` there are no row actions, so no Actions column. */
export const BRAND_COLUMNS_READ_ONLY: readonly ColumnDef[] = BRAND_COLUMNS.filter(column => column.id !== 'actions');

interface BrandsPanelProps {
  /** Catalog Settings tab strip, shown at the top of the table card. */
  tabs?: ReactNode;
  /** `brand.manage` (ADR-0015): New brand, Edit, Activate / Deactivate. */
  canManage: boolean;
}

/**
 * Catalog Settings → Brands (S-02, ADR-0007 D-01: a global catalog shared by
 * every branch). Same patterns as the Units of measure tab.
 */
export function BrandsPanel({ tabs, canManage }: BrandsPanelProps) {
  const toast = useToast();
  const settings = useTableSettings('brands', canManage ? BRAND_COLUMNS : BRAND_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  // Same default as the UOM tab: inactive entries stay hidden until ticked.
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; brand: Brand } | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const result = await listBrands();
        if (ignore) return;
        setBrands([...result].sort(byName));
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
  const putBrand = (saved: Brand) => setBrands(current => upsertRow(current, saved).sort(byName));
  const listed = useMemo(() => (showInactive ? brands : brands.filter(brand => brand.active)), [brands, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? listed.filter(brand => brand.name.toLowerCase().includes(query)) : listed;
  }, [listed, search]);

  async function handleSubmit(values: BrandPatch) {
    if (dialog?.mode === 'edit') {
      const updated = await updateBrand(dialog.brand.id, values);
      const changes: string[] = [];
      if (values.name !== undefined) changes.push(`${dialog.brand.name} → ${updated.name}`);
      if (values.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
      toast.success({ title: 'Brand updated', detail: changes.join(' · ') });
      putBrand(updated);
    } else {
      const created = await createBrand({ name: values.name ?? '' });
      toast.success({ title: 'Brand created', detail: `${created.name} was added.` });
      putBrand(created);
    }
    setDialog(null);
  }

  async function toggleActive(brand: Brand) {
    setTogglingId(brand.id);
    setToggleError(undefined);
    try {
      const updated = await updateBrand(brand.id, { active: !brand.active });
      toast.success(
        brand.active
          ? { title: 'Brand deactivated', detail: `${brand.name} is now inactive.` }
          : { title: 'Brand activated', detail: `${brand.name} is now active.` },
      );
      putBrand(updated);
    } catch (err) {
      setToggleError(`Couldn't ${brand.active ? 'deactivate' : 'activate'} ${brand.name}: ${describeMasterError(err)}`);
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const brandsText = (count: number) => `${count} ${count === 1 ? 'brand' : 'brands'}`;
  const countText = searching ? `${shown.length} of ${brandsText(listed.length)}` : brandsText(listed.length);
  const inactiveCount = brands.filter(brand => !brand.active).length;
  const footerText = `${brandsText(brands.length)} · ${
    inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`
  } · shared by every branch`;
  const show = settings.isVisible;

  let body: ReactNode = null;
  if (status === 'loading') body = <LoadingState label="Loading brands…" />;
  else if (status === 'error') body = <ErrorState message={error} onRetry={reload} />;
  else if (shown.length === 0) {
    body = (
      <EmptyState
        title={brands.length === 0 ? 'No brands yet' : searching ? 'No brands match your search' : 'No active brands'}
        message={
          brands.length === 0
            ? 'Add the brands you buy, for example Dalda or Shan.'
            : searching
              ? 'Check the spelling or clear the search.'
              : 'Tick “Show inactive” to see the inactive brands.'
        }
        action={
          brands.length === 0 && canManage ? (
            <Button size="sm" onClick={openCreate}>
              New brand
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Brands" maxHeight="calc(100vh - 340px)">
        {shown.map(brand => (
          <DataRow key={brand.id} className={brand.active ? '' : 'opacity-60'}>
            {show('brand') ? <DataCell className="text-[13.5px]! font-semibold">{brand.name}</DataCell> : null}
            {show('status') ? (
              <DataCell>
                <ActiveStatusBadge active={brand.active} />
              </DataCell>
            ) : null}
            {show('updated') ? <DataCell className="text-ink-secondary">{formatDate(brand.updated_at)}</DataCell> : null}
            {show('actions') && canManage ? (
              <DataCell align="right">
                <div className="flex justify-end gap-1.5">
                  <Button
                    size="xs"
                    variant="secondary"
                    aria-label={`Edit ${brand.name}`}
                    onClick={() => setDialog({ mode: 'edit', brand })}
                  >
                    Edit
                  </Button>
                  <Button
                    size="xs"
                    variant={brand.active ? 'danger-text' : 'ghost'}
                    aria-label={`${brand.active ? 'Deactivate' : 'Activate'} ${brand.name}`}
                    onClick={() => void toggleActive(brand)}
                    disabled={togglingId === brand.id}
                  >
                    {brand.active ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </DataCell>
            ) : null}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Brands"
        description="Brands of the items you buy. One list shared by every branch. Names are unique."
        actions={canManage ? <Button onClick={openCreate}>New brand</Button> : undefined}
      />

      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search brands by name"
                placeholder="Search brands"
                value={search}
                onChange={event => setSearch(event.target.value)}
                onClear={() => setSearch('')}
                className="w-full max-w-[280px] [&_input]:h-9"
              />
              <Checkbox label="Show inactive" checked={showInactive} onChange={setShowInactive} />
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
        {status === 'live' && brands.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">{footerText}</p>
        ) : null}
      </div>

      {dialog ? (
        <BrandFormDialog
          mode={dialog.mode}
          brand={dialog.mode === 'edit' ? dialog.brand : undefined}
          onSubmit={handleSubmit}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
