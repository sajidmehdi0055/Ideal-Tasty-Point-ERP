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
import { getItem, listItems } from '../../items/api';
import type { Item } from '../../items/types';
import { listBrands } from '../brands/api';
import type { Brand } from '../brands/types';
import { describeMasterError } from '../shared';
import { listUoms } from '../uom/api';
import type { Uom } from '../uom/types';
import { createPackVariant, listPackVariants, updatePackVariant } from './api';
import { PackVariantFormDialog } from './PackVariantFormDialog';
import type { PackVariant, PackVariantInput, PackVariantPatch } from './types';

type Status = 'loading' | 'live' | 'error';

/**
 * Items are read in one list call (the server's largest page) to name the
 * variants; items beyond it are read one by one. The pack-variant list itself
 * carries only ids (contract gap noted in the 2A report).
 */
const ITEM_LOOKUP_LIMIT = 500;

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

interface Row {
  variant: PackVariant;
  item: Item | undefined;
  brand: Brand | undefined;
  pack: Uom | undefined;
}

interface Loaded {
  variants: PackVariant[];
  items: Map<string, Item>;
  brands: Brand[];
  uoms: Uom[];
}

async function loadAll(): Promise<Loaded> {
  const [variants, brands, uoms, itemPage] = await Promise.all([
    listPackVariants(),
    listBrands(),
    listUoms(),
    listItems({ limit: ITEM_LOOKUP_LIMIT }),
  ]);
  const items = new Map(itemPage.items.map(item => [item.id, item]));
  const missing = [...new Set(variants.map(variant => variant.item_id))].filter(id => !items.has(id));
  const extra = await Promise.all(missing.map(id => getItem(id).catch(() => null)));
  for (const item of extra) if (item) items.set(item.id, item);
  return { variants, items, brands, uoms };
}

/** "1 BAG = 25 kg" — conversion factor × the item's base unit (ADR-0007 D-04). */
export function conversionText(row: Row): { text: string; full: string } {
  const factor = formatQuantity(row.variant.conversion_factor);
  const base = row.item ? unitLabel(row.item.base_uom) : '';
  const pack = row.pack?.name ?? 'pack';
  return { text: `1 ${pack} = ${factor.text} ${base}`.trim(), full: `1 ${pack} = ${factor.full} ${base}`.trim() };
}

interface PackVariantsPanelProps {
  tabs?: ReactNode;
  /** `pack_variant.manage` (ADR-0015): New pack variant, Edit, Activate / Deactivate. */
  canManage: boolean;
}

/** Catalog Settings → Pack variants (S-02): item + brand + pack unit + conversion factor, for this branch's items. */
export function PackVariantsPanel({ tabs, canManage }: PackVariantsPanelProps) {
  const toast = useToast();
  const settings = useTableSettings('pack-variants', canManage ? PACK_VARIANT_COLUMNS : PACK_VARIANT_COLUMNS_READ_ONLY);
  const searchRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' } | { mode: 'edit'; row: Row } | null>(null);
  const [togglingId, setTogglingId] = useState<string>();
  const [toggleError, setToggleError] = useState<string>();

  useSlashFocus(searchRef, { onClear: () => setSearch('') });

  useEffect(() => {
    let ignore = false;
    async function load() {
      setStatus(current => (current === 'live' ? 'live' : 'loading'));
      try {
        const loaded = await loadAll();
        if (ignore) return;
        setData(loaded);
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

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const brands = new Map(data.brands.map(brand => [brand.id, brand]));
    const uoms = new Map(data.uoms.map(uom => [uom.id, uom]));
    const compare = (a?: string, b?: string) => (a ?? '').localeCompare(b ?? '', 'en', { sensitivity: 'base' });
    return data.variants
      .map(variant => ({
        variant,
        item: data.items.get(variant.item_id),
        brand: brands.get(variant.brand_id),
        pack: uoms.get(variant.pack_uom_id),
      }))
      .sort(
        (a, b) =>
          compare(a.item?.item_name, b.item?.item_name) ||
          compare(a.brand?.name, b.brand?.name) ||
          compare(a.pack?.name, b.pack?.name) ||
          Number(a.variant.conversion_factor) - Number(b.variant.conversion_factor),
      );
  }, [data]);

  const listed = useMemo(() => (showInactive ? rows : rows.filter(row => row.variant.active)), [rows, showInactive]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return listed;
    return listed.filter(row =>
      [row.item?.item_name, row.item?.item_code, row.brand?.name, row.pack?.name].some(text =>
        (text ?? '').toLowerCase().includes(query),
      ),
    );
  }, [listed, search]);

  async function handleCreate(input: PackVariantInput, item: Item) {
    await createPackVariant(input);
    const pack = data?.uoms.find(uom => uom.id === input.pack_uom_id);
    const brand = data?.brands.find(candidate => candidate.id === input.brand_id);
    toast.success({
      title: 'Pack variant created',
      detail: `${item.item_name} · ${brand?.name ?? ''} · 1 ${pack?.name ?? 'pack'} = ${formatQuantity(input.conversion_factor).full} ${unitLabel(item.base_uom)}`,
    });
    setDialog(null);
    reload();
  }

  async function handleUpdate(row: Row, patch: PackVariantPatch) {
    const updated = await updatePackVariant(row.variant.id, patch);
    const changes: string[] = [];
    if (patch.conversion_factor !== undefined) {
      changes.push(`${conversionText(row).full} → ${conversionText({ ...row, variant: updated }).full}`);
    }
    if (patch.active !== undefined) changes.push(updated.active ? 'Inactive → Active' : 'Active → Inactive');
    toast.success({ title: 'Pack variant updated', detail: `${row.item?.item_name ?? 'Item'} · ${changes.join(' · ')}` });
    setDialog(null);
    reload();
  }

  async function toggleActive(row: Row) {
    const name = `${row.item?.item_name ?? 'Item'} · ${row.pack?.name ?? 'pack'}`;
    setTogglingId(row.variant.id);
    setToggleError(undefined);
    try {
      await updatePackVariant(row.variant.id, { active: !row.variant.active });
      toast.success(
        row.variant.active
          ? { title: 'Pack variant deactivated', detail: `${name} is now inactive.` }
          : { title: 'Pack variant activated', detail: `${name} is now active.` },
      );
      reload();
    } catch (err) {
      setToggleError(`Couldn't ${row.variant.active ? 'deactivate' : 'activate'} ${name}: ${describeMasterError(err)}`);
    } finally {
      setTogglingId(undefined);
    }
  }

  const openCreate = () => setDialog({ mode: 'create' });
  const searching = search.trim() !== '';
  const plural = (count: number) => `${count} pack ${count === 1 ? 'variant' : 'variants'}`;
  const countText = searching ? `${shown.length} of ${plural(listed.length)}` : plural(listed.length);
  const inactiveCount = rows.filter(row => !row.variant.active).length;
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
          const label = `${row.item?.item_name ?? 'Unknown item'} · ${row.pack?.name ?? 'pack'}`;
          return (
            <DataRow key={row.variant.id} className={row.variant.active ? '' : 'opacity-60'}>
              {show('item') ? (
                <DataCell>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate text-[13.5px] font-semibold text-ink">{row.item?.item_name ?? 'Unknown item'}</span>
                    <span className="text-xs text-ink-muted">{row.item?.item_code ?? row.variant.item_id}</span>
                  </span>
                </DataCell>
              ) : null}
              {show('brand') ? <DataCell>{row.brand?.name ?? 'Unknown brand'}</DataCell> : null}
              {show('pack') ? <DataCell className="font-medium">{row.pack?.name ?? 'Unknown unit'}</DataCell> : null}
              {show('conversion') ? (
                <DataCell className="tabular-nums" title={conversion.full}>
                  {conversion.text}
                </DataCell>
              ) : null}
              {show('status') ? (
                <DataCell>
                  <ActiveStatusBadge active={row.variant.active} />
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
                      variant={row.variant.active ? 'danger-text' : 'ghost'}
                      aria-label={`${row.variant.active ? 'Deactivate' : 'Activate'} ${label}`}
                      onClick={() => void toggleActive(row)}
                      disabled={togglingId === row.variant.id}
                    >
                      {row.variant.active ? 'Deactivate' : 'Activate'}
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

      {dialog && data ? (
        <PackVariantFormDialog
          mode={dialog.mode}
          packVariant={dialog.mode === 'edit' ? dialog.row.variant : undefined}
          item={dialog.mode === 'edit' ? dialog.row.item : undefined}
          brands={data.brands}
          uoms={data.uoms}
          onCreate={handleCreate}
          onUpdate={patch => (dialog.mode === 'edit' ? handleUpdate(dialog.row, patch) : Promise.resolve())}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
