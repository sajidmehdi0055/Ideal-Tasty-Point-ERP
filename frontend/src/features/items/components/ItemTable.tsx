import { Link } from 'react-router-dom';
import { ActiveStatusBadge, Badge, getButtonClassName } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, type ColumnDef, type TableSettings } from '../../../design-system/data-table';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { PrimaryTypeBadge } from './PrimaryTypeBadge';
import { formatRs, hasNoPrice, ItemCostText, StockStatusBadge } from './PricesLevelsTab';
import type { Item, ItemLevels } from '../types';
import { UrduName } from '../urdu';

/** Item Master columns (screenId 'items'). Item and Actions can never be hidden. */
export const ITEM_COLUMNS: readonly ColumnDef[] = [
  { id: 'item', label: 'Item', required: true, minWidth: 220 },
  { id: 'type', label: 'Primary type', minWidth: 140, defaultWidth: 220 },
  { id: 'base_uom', label: 'Base unit', minWidth: 90, defaultWidth: 130 },
  // Not in the approved Figma (132:13622): hidden until shown from the Columns menu (owner decision 2026-10-08).
  { id: 'brand', label: 'Brand', minWidth: 120, defaultWidth: 180, defaultHidden: true },
  // ADR-0019 D-01 (design section 4: optional "Approval" tag column).
  { id: 'approval', label: 'Kitchen approval', minWidth: 120, defaultWidth: 150 },
  { id: 'status', label: 'Status', minWidth: 100, defaultWidth: 130 },
  { id: 'actions', label: 'Actions', required: true, minWidth: 96, defaultWidth: 120, align: 'right', resizable: false, pin: 'right' },
];

/** What the signed-in user may see of Mahir 4.1 (contract D-8 / D-9). */
export interface ItemColumnAccess {
  /** stock.view: Store stock, Kitchen stock, Reorder and Stock status (the list is read with levels=true). */
  levels: boolean;
  /** purchase.view: Last price and Min–max. */
  rates: boolean;
  /** item.cost.view: Avg cost and Stock value. */
  cost: boolean;
}

/**
 * Item Master columns for this user (Mahir 4.1 F-1). A column the user may
 * not see is left out of the table and the Columns menu — never shown blank.
 */
export function itemColumns(access: ItemColumnAccess): readonly ColumnDef[] {
  if (!access.levels) return ITEM_COLUMNS;
  const column = (id: string) => ITEM_COLUMNS.find(entry => entry.id === id)!;
  /** Off at first where there is a Columns menu, so that all shown columns fit at 1280 px; shown where there is none. */
  const optional = (definition: ColumnDef): ColumnDef => ({ ...definition, defaultHidden: 'with-menu' });
  /** Never narrower than its heading and amounts need; the Item column takes the spare room. */
  const fixed = (id: string, label: string, width: number, align?: 'right'): ColumnDef => ({ id, label, minWidth: width, defaultWidth: width, ...(align ? { align } : {}) });
  return [
    { ...column('item'), minWidth: 190 },
    optional({ id: 'category', label: 'Category', minWidth: 110, defaultWidth: 140 }),
    optional(column('type')),
    fixed('stock', 'Store stock', 118, 'right'),
    fixed('kitchen_stock', 'Kitchen stock', 134, 'right'),
    optional(column('base_uom')),
    ...(access.cost ? [fixed('avg_cost', 'Avg cost', 128, 'right')] : []),
    ...(access.rates
      ? [
          optional({ id: 'last_price', label: 'Last price', minWidth: 90, defaultWidth: 110, align: 'right' }),
          optional({ id: 'min_max', label: 'Min–max', minWidth: 110, defaultWidth: 130, align: 'right' }),
        ]
      : []),
    ...(access.cost ? [fixed('stock_value', 'Stock value', 118, 'right')] : []),
    optional({ id: 'reorder', label: 'Reorder', minWidth: 80, defaultWidth: 100, align: 'right' }),
    fixed('level', 'Stock status', 126),
    column('brand'),
    { ...column('approval'), defaultHidden: true },
    optional(column('status')),
    { ...column('actions'), defaultWidth: 96 },
  ];
}

interface ItemTableProps {
  items: Item[];
  canEdit: boolean;
  settings: TableSettings;
}

/** "—" for a value the server did not send. */
function Dash() {
  return <span className="text-ink-muted">—</span>;
}

function Amount({ value }: { value: string | null | undefined }) {
  if (value === null || value === undefined) return <Dash />;
  const formatted = formatQuantity(value);
  return <span title={formatted.full}>{formatted.text}</span>;
}

/** "12.5 kg": a stock figure with its unit; the full figure on hover. */
function StockText({ value, unit }: { value: string | undefined; unit: string }) {
  if (value === undefined) return <Dash />;
  const formatted = formatQuantity(value);
  return (
    <span title={`${formatted.full} ${unit}`}>
      {formatted.text} <span className="text-xs font-medium text-ink-muted">{unit}</span>
    </span>
  );
}

/** Stock value = the quantity valued (store + kitchen + on the way) × the cost; "—" says why there is none. */
function StockValueCell({ levels, unit }: { levels: ItemLevels | undefined; unit: string }) {
  if (!levels || levels.stock_value === null || levels.stock_value === undefined) {
    const why = !levels ? undefined : hasNoPrice(levels) ? 'No price: receiving ya default price chahiye' : 'Stock is below zero';
    return (
      <span title={why}>
        <Dash />
      </span>
    );
  }
  const title = levels.unit_cost ? `${formatQuantity(levels.branch_stock).full} ${unit} × ${formatRs(levels.unit_cost).full}` : undefined;
  return <span title={title}>{formatQuantity(levels.stock_value).text}</span>;
}

export function ItemTable({ items, canEdit, settings }: ItemTableProps) {
  const compact = settings.density === 'compact';
  const show = settings.isVisible;
  return (
    <DataTable settings={settings} ariaLabel="Items" maxHeight="calc(100vh - 360px)">
      {items.map(item => (
        <DataRow key={item.id}>
          {show('item') ? (
            <DataCell title={`${item.item_name} · ${item.item_code}`}>
              {/* Comfortable: code under the name. Compact: code on the name's line. */}
              <span className={`flex min-w-0 leading-[normal] max-sm:max-w-[128px] ${compact ? 'items-baseline gap-2.5' : 'flex-col gap-px'}`}>
                <span className="truncate text-sm font-semibold text-ink">
                  {!item.active && !show('status') ? (
                    <>
                      <Badge tone="neutral">Inactive</Badge>{' '}
                    </>
                  ) : null}
                  {item.item_name}
                  {item.name_ur ? (
                    <>
                      {' '}
                      <UrduName value={item.name_ur} className="font-medium" />
                    </>
                  ) : null}
                </span>
                <span className={`text-xs font-medium text-ink-muted ${compact ? 'shrink-0' : 'truncate'}`}>{item.item_code}</span>
              </span>
            </DataCell>
          ) : null}
          {show('category') ? (
            <DataCell title={item.category_name ?? undefined}>{item.category_name ?? <Dash />}</DataCell>
          ) : null}
          {show('type') ? (
            <DataCell>
              <PrimaryTypeBadge type={item.primary_item_type} />
            </DataCell>
          ) : null}
          {show('stock') ? (
            <DataCell align="right" className="tabular-nums font-semibold">
              <StockText value={item.levels?.store_stock} unit={unitLabel(item.base_uom)} />
            </DataCell>
          ) : null}
          {show('kitchen_stock') ? (
            <DataCell align="right" wrap className="tabular-nums font-semibold">
              <StockText value={item.levels?.kitchen_stock} unit={unitLabel(item.base_uom)} />
              {item.levels && Number(item.levels.in_transit) > 0 ? (
                <span className="block text-[11.5px] leading-4 font-medium text-ink-muted" title="Sent from one place, not yet received at the other; counted in Stock value">
                  + {formatQuantity(item.levels.in_transit).text} {unitLabel(item.base_uom)} on the way
                </span>
              ) : null}
            </DataCell>
          ) : null}
          {/* Display label (kg, L, pcs); the stored base UOM is unchanged and shown on hover. */}
          {show('base_uom') ? (
            <DataCell title={item.base_uom} className="text-[13.5px]! font-medium">
              {unitLabel(item.base_uom)}
            </DataCell>
          ) : null}
          {show('avg_cost') ? (
            <DataCell align="right" className="tabular-nums">
              {item.levels ? <ItemCostText levels={item.levels} /> : <Dash />}
            </DataCell>
          ) : null}
          {show('last_price') ? (
            <DataCell align="right" className="tabular-nums">
              <Amount value={item.levels?.last_rate} />
            </DataCell>
          ) : null}
          {show('min_max') ? (
            <DataCell align="right" className="tabular-nums">
              {item.levels?.min_rate && item.levels.max_rate ? (
                <>
                  <Amount value={item.levels.min_rate} /> – <Amount value={item.levels.max_rate} />
                </>
              ) : (
                <Dash />
              )}
            </DataCell>
          ) : null}
          {show('stock_value') ? (
            <DataCell align="right" className="tabular-nums">
              <StockValueCell levels={item.levels} unit={unitLabel(item.base_uom)} />
            </DataCell>
          ) : null}
          {show('reorder') ? (
            <DataCell align="right" className="tabular-nums" title="Suggested quantity to order, in the base unit">
              <Amount value={item.levels?.suggested_qty} />
            </DataCell>
          ) : null}
          {show('level') ? <DataCell>{item.levels ? <StockStatusBadge status={item.levels.status} /> : <Dash />}</DataCell> : null}
          {show('brand') ? <DataCell title={item.brand}>{item.brand}</DataCell> : null}
          {show('approval') ? (
            <DataCell>
              {item.needs_kitchen_approval ? <Badge tone="warning">Needs approval</Badge> : <span className="text-ink-muted">—</span>}
            </DataCell>
          ) : null}
          {show('status') ? (
            <DataCell>
              <ActiveStatusBadge active={item.active} />
            </DataCell>
          ) : null}
          {show('actions') ? (
            <DataCell align="right" pin="right">
              {canEdit ? (
                <Link
                  to={`/items/${item.id}/edit`}
                  state={{ item }}
                  className={getButtonClassName({ variant: 'secondary', size: 'xs' })}
                >
                  Edit
                </Link>
              ) : (
                <span className="text-xs text-ink-muted">View only</span>
              )}
            </DataCell>
          ) : null}
        </DataRow>
      ))}
    </DataTable>
  );
}
