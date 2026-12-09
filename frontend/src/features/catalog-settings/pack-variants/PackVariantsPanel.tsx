import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import { formatQuantity, unitLabel } from '../../../lib/format';
import { upsertRow } from '../../../lib/paging';
import type { Item } from '../../items/types';
import { listBrands } from '../brands/api';
import type { Brand } from '../brands/types';
import { describeMasterError } from '../shared';
import { listUoms } from '../uom/api';
import type { Uom } from '../uom/types';
import { createPackVariant, listPackVariants, updatePackVariant } from './api';
import { PackVariantFormDialog } from './PackVariantFormDialog';
import type { PackVariantInput, PackVariantPatch, PackVariantView } from './types';

type Status = 'loading' | 'live' | 'error';

/** Pack variants columns (screenId 'pack-variants'). Item and Actions can never be hidden. */
export const PACK_VARIANT_COLUMNS: readonly ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 200 },
  { id: 'brand', label: 'Brand', minWidth: 120, defaultWidth: 170 },
  { id: 'pack', label: 'Pack unit', minWidth: 96, defaultWidth: 120 },
  { id: 'conversion', label: 'Conversion', minWidth: 160, defaultWidth: 220 },
  { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 130 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 180, defaultWidth: 210, align: 'right', resizable: false },
];
/** Without `pack_variant.manage` there are no row actions, so no Actions column. */
export const PACK_VARIANT_COLUMNS_READ_ONLY: readonly ColumnDef[] = PACK_VARIANT_COLUMNS.filter(
  column => column.id !== 'actions',
);

/** Brands and units for the New / Edit dialog: read when a dialog first opens, then kept. */
interface DialogMasters {
  brands: Brand[];
  uoms: Uom[];
}

/** "1 BAG = 25 kg" — conversion factor × the item's base unit (ADR-0007 D-04). */
export function conversionText(row: PackVariantView): { text: string; full: string } {
  const factor = formatQuantity(row.conversion_factor);
  const base = unitLabel(row.base_uom);
  const pack = row.pack_uom_name;
  return { text: `1 ${pack} = ${factor.text} ${base}`.trim(), full: `1 ${pack} = ${factor.full} ${base}`.trim() };
}

/**
 * The item of a row for the Edit dialog, which shows its name, code and base
 * unit read-only. The pack-variant answer does not carry the item's type,
 * brand text or dates; the dialog never reads them.
 */
function itemOf(row: PackVariantView): Item {
  return {
    id: row.item_id,
    item_code: row.item_code,
    item_name: row.item_name,
    base_uom: row.base_uom,
    active: row.item_active,
    primary_item_type: 'RAW_MATERIAL',
    brand: '',
    branch_id: '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const compareText = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
function sortRows(rows: PackVariantView[]): PackVariantView[] {
  return [...rows].sort(
    (a, b) =>
      compareText(a.item_name, b.item_name) ||
      compareText(a.brand_name, b.brand_name) ||
      compareText(a.pack_uom_name, b.pack_uom_name) ||
      Number(a.conversion_factor) - Number(b.conversion_factor),
  );
}

interface PackVariantsPanelProps {
  tabs?: ReactNode;
  /** `pack_variant.manage` (ADR-0015): New pack variant, Edit, Activate / Deactivate. */
  canManage: boolean;
}

/**
 * Catalog Settings → Pack variants (S-02): item + brand + pack unit + conversion
 * factor, for this branch's items. ADR-0021: one request opens the panel — each
 * row carries its item, brand and unit names (the list is small master data,
 * revalidated with an ETag); brands and units are read only when New / Edit
 * opens; a save changes only its own row, from the save answer.
 */
export function PackVariantsPanel({ tabs, canManage }: PackVariantsPanelProps) {
  const toast = useToast();
  const settings = useTableSettings('pack-variants', canManage ? PACK_VARIANT_COLUMNS : PACK_VARIANT_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const [variants, setVariants] = useState<PackVariantView[] | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; row: PackVariantView } | null>(null);
  const [masters, setMasters] = useState<DialogMasters | null>(null);
  const [mastersError, setMastersError] = useState<string>();
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const loaded = await listPackVariants();
        if (ignore) return;
        setVariants(loaded);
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

  // Brands and units for the dialog, read once when a dialog first opens.
  const wantMasters = dialog !== null && masters === null;
  useEffect(() => {
    if (!wantMasters) return;
    let ignore = false;
    Promise.all([listBrands(), listUoms()])
      .then(([brands, uoms]) => {
        if (!ignore) setMasters({ brands, uoms });
      })
      .catch((err: unknown) => {
        if (!ignore) setMastersError(describeMasterError(err));
      });
    return () => {
      ignore = true;
    };
  }, [wantMasters]);

  const reload = () => setReloadToken(token => token + 1);
  /** ADR-0021 D-01.1: put the saved variant (server answer) in place; no list reload. */
  const putRow = (saved: PackVariantView) => setVariants(current => sortRows(upsertRow(current ?? [], saved)));

  const rows = useMemo<PackVariantView[]>(() => sortRows(variants ?? []), [variants]);

  const listed = useMemo(() => (showInactive ? rows : rows.filter(row => row.active)), [rows, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return listed;
    return listed.filter(row =>
      [row.item_name, row.item_code, row.brand_name, row.pack_uom_name].some(text => text.toLowerCase().includes(query)),
    );
  }, [listed, search]);

  async function handleCreate(input: PackVariantInput, item: Item) {
    const created = await createPackVariant(input);
    toast.success({
      title: 'Pack variant created',
      detail: `${item.item_name} · ${created.brand_name} · 1 ${created.pack_uom_name} = ${formatQuantity(input.conversion_factor).full} ${unitLabel(item.base_uom)}`,
    });
    setDialog(null);
    putRow(created);
  }

  async function handleUpdate(row: PackVariantView, patch: PackVariantPatch) {
    const updated = await updatePackVariant(row.id, patch);
    const changes: string[] = [];
    if (patch.conversion_factor !== undefined) {
      changes.push(`${conversionText(row).full} → ${conversionText(updated).full}`);
    }
    if (patch.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
    toast.success({ title: 'Pack variant updated', detail: `${row.item_name} · ${changes.join(' · ')}` });
    setDialog(null);
    putRow(updated);
  }

  async function toggleActive(row: PackVariantView) {
    const name = `${row.item_name} · ${row.pack_uom_name}`;
    setTogglingId(row.id);
    setToggleError(undefined);
    try {
      const updated = await updatePackVariant(row.id, { active: !row.active });
      toast.success(
        row.active
          ? { title: 'Pack variant deactivated', detail: `${name} is now inactive.` }
          : { title: 'Pack variant activated', detail: `${name} is now active.` },
      );
      putRow(updated);
    } catch (err) {
      setToggleError(`Couldn't ${row.active ? 'deactivate' : 'activate'} ${name}: ${describeMasterError(err)}`);
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const plural = (count: number) => `${count} pack ${count === 1 ? 'variant' : 'variants'}`;
  const countText = searching ? `${shown.length} of ${plural(listed.length)}` : plural(listed.length);
  const inactiveCount = rows.filter(row => !row.active).length;
  const footerText = `${plural(rows.length)} · ${
    inactiveCount === 0 ? 'all active' : `${inactiveCount} inactive${showInactive ? '' : ' hidden'}`
  } · 1 pack = conversion factor × the item's base unit`;
  const show = settings.isVisible;

  let body: ReactNode = null;
  if (status === 'loading') body = <LoadingState label="Loading pack variants…" />;
  else if (status === 'error') body = <ErrorState message={error} onRetry={reload} />;
  else if (shown.length === 0) {
    body = (
      <EmptyState
        title={rows.length === 0 ? 'No pack variants yet' : searching ? 'No pack variants match your search' : 'No active pack variants'}
        message={
          rows.length === 0
            ? 'Add how each item is bought, for example Ghee in a 16 kg tin or Basmati Rice in a 25 kg bag.'
            : searching
              ? 'Search by item name or code, brand or pack unit.'
              : 'Tick “Show inactive” to see the inactive pack variants.'
        }
        action={
          rows.length === 0 && canManage ? (
            <Button size="sm" onClick={openCreate}>
              New pack variant
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Pack variants" maxHeight="calc(100vh - 340px)">
        {shown.map(row => {
          const conversion = conversionText(row);
          const label = `${row.item_name} · ${row.pack_uom_name}`;
          return (
            <DataRow key={row.id} className={row.active ? '' : 'opacity-60'}>
              {show('item') ? (
                <DataCell>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{row.item_name}</span>
                    <span className="text-xs text-ink-muted">{row.item_code}</span>
                  </span>
                </DataCell>
              ) : null}
              {show('brand') ? <DataCell>{row.brand_name}</DataCell> : null}
              {show('pack') ? <DataCell className="font-medium">{row.pack_uom_name}</DataCell> : null}
              {show('conversion') ? (
                <DataCell className="tabular-nums" title={conversion.full}>
                  {conversion.text}
                </DataCell>
              ) : null}
              {show('status') ? (
                <DataCell>
                  <ActiveStatusBadge active={row.active} />
                </DataCell>
              ) : null}
              {show('actions') && canManage ? (
                <DataCell align="right">
                  <div className="flex justify-end gap-1.5">
                    <Button size="xs" variant="secondary" aria-label={`Edit ${label}`} onClick={() => setDialog({ mode: 'edit', row })}>
                      Edit
                    </Button>
                    <Button
                      size="xs"
                      variant={row.active ? 'danger-text' : 'ghost'}
                      aria-label={`${row.active ? 'Deactivate' : 'Activate'} ${label}`}
                      onClick={() => void toggleActive(row)}
                      disabled={togglingId === row.id}
                    >
                      {row.active ? 'Deactivate' : 'Activate'}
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
        title="Pack variants"
        description="How each item is bought: brand, pack unit and how many base units are in one pack. The item's base unit never changes."
        actions={canManage ? <Button onClick={openCreate}>New pack variant</Button> : undefined}
      />

      <div className="rounded-card border border-line bg-canvas shadow-card">
        {tabs}
        <DataTableToolbar
          start={
            <>
              <SearchField
                ref={searchRef}
                shortcutHint="/"
                label="Search pack variants by item, brand or pack unit"
                placeholder="Search item, brand or pack"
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
        {status === 'live' && rows.length > 0 ? (
          <p className="border-t border-line px-4 py-3 text-xs text-ink-muted">{footerText}</p>
        ) : null}
      </div>

      {dialog && !masters && mastersError ? (
        <p role="alert" className="rounded-control bg-danger-50 px-3.5 py-2.5 text-[13px] font-medium text-danger-700">
          Couldn't open the form: {mastersError}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setMastersError(undefined);
              setDialog(null);
            }}
          >
            Close
          </button>
        </p>
      ) : null}
      {dialog && masters ? (
        <PackVariantFormDialog
          mode={dialog.mode}
          packVariant={dialog.mode === 'edit' ? dialog.row : undefined}
          item={dialog.mode === 'edit' ? itemOf(dialog.row) : undefined}
          brands={masters.brands}
          uoms={masters.uoms}
          onCreate={handleCreate}
          onUpdate={patch => (dialog.mode === 'edit' ? handleUpdate(dialog.row, patch) : Promise.resolve())}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
