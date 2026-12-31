import { useEffect, useState, type ReactNode } from 'react';
import { Badge, Input, Select, type BadgeTone } from '../../../design-system/components';
import { InfoIcon } from '../../../design-system/icons';
import { formatQuantity, unitLabel } from '../../../lib/format';
import { listItemCategories } from '../../catalog-settings/categories/api';
import type { ItemCategory } from '../../catalog-settings/categories/types';
import { describeMasterError } from '../../catalog-settings/shared';
import { ITEM_STOCK_STATUS_LABELS, type Item, type ItemLevels, type ItemStockStatus } from '../types';
import { SHELF_LIFE_MAX, SHELF_LIFE_UNIT_LABELS, SHELF_LIFE_UNITS, shelfLifeText, type ShelfLifeUnit, type ShelfLifeValues } from '../shelf-life';
import type { LevelErrors, LevelField, LevelValues, PricesLevelsErrors, PricesLevelsField, PricesLevelsValues } from '../validation';
import { CostHistoryTable } from './CostHistoryTable';
import { KitchenLevels } from './KitchenLevels';

/** Tab label (owner-approved design "Stock and purchase design (Phase 4)"). */
export const PRICES_LEVELS_TAB_LABEL = 'Qeemat aur levels';

const STATUS_TONES: Record<ItemStockStatus, BadgeTone> = {
  OUT: 'danger',
  LOW: 'danger',
  REORDER: 'warning',
  OK: 'success',
  NO_LEVELS: 'neutral',
};

/** Stock status of an item (contract D-6). `shown`: another wording and colour of the same status (Mahir 6.9 Low stock). */
export function StockStatusBadge({ status, shown }: { status: ItemStockStatus; shown?: { label: string; tone: BadgeTone } }) {
  return (
    <Badge tone={shown?.tone ?? STATUS_TONES[status]} dot={!shown && status !== 'NO_LEVELS'}>
      {shown?.label ?? ITEM_STOCK_STATUS_LABELS[status]}
    </Badge>
  );
}

/** "Rs 1,250.5" (rates and costs are decimal strings; full value on hover). */
export function formatRs(value: string): { text: string; full: string } {
  const formatted = formatQuantity(value);
  return { text: `Rs ${formatted.text}`, full: `Rs ${formatted.full}` };
}

/** "No price" has one meaning on every screen: no average and no default price. False when the cost may not be seen (no key). */
export const hasNoPrice = (levels: ItemLevels): boolean => levels.unit_cost === null;

/**
 * The effective cost of an item: the average, else the default price with
 * "default price" under it, else "No price". Only rendered for an
 * `item.cost.view` holder (the keys are absent for everyone else).
 */
export function ItemCostText({ levels }: { levels: ItemLevels }) {
  if (!levels.unit_cost) {
    return (
      <span className="text-ink-muted" title="Rate nahi: receiving ya default price chahiye">
        No price
      </span>
    );
  }
  const value = formatRs(levels.unit_cost);
  return (
    <span title={value.full}>
      {value.text}
      {levels.cost_source === 'DEFAULT' ? <span className="block text-[11.5px] leading-4 font-medium text-ink-muted">default price</span> : null}
    </span>
  );
}

type CategoriesState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; categories: ItemCategory[] };

interface PricesLevelsTabProps {
  values: PricesLevelsValues;
  onChange: (field: PricesLevelsField, value: string) => void;
  errors: PricesLevelsErrors;
  /** The saved item (edit), with `levels` when the user has stock.view. */
  item?: Item | undefined;
  /** Base unit typed / saved on the item, for the "per kg" labels. */
  baseUom: string;
  /** item.edit: category and levels can be changed (D-9). */
  canEdit: boolean;
  /** item.cost.view: average cost, default price and history (D-8). */
  canViewCost: boolean;
  /** purchase.view: last / min / max price (D-9). */
  canViewRates: boolean;
  disabled: boolean;
  /** Mahir 5.6: the item's shelf life (edited with item.edit; text otherwise). */
  shelfLife?: ShelfLifeValues | undefined;
  onShelfLifeChange?: ((next: ShelfLifeValues) => void) | undefined;
  shelfLifeError?: string | undefined;
  /** Mahir 6.9: what is typed for each kitchen of `item.kitchen_levels`, by location id. */
  kitchens?: { values: Record<string, LevelValues>; errors: Record<string, LevelErrors | undefined>; onChange: (locationId: string, field: LevelField, value: string) => void } | undefined;
}

/**
 * Item form tab "Qeemat aur levels" (Mahir 4.1 F-2): category, default price,
 * read-only average / last / min / max, the three stock levels of the stores and
 * (Mahir 6.9) of each kitchen in the base unit and the average-cost history. Nothing here blocks a save beyond the
 * server's own checks (contract 5.2).
 */
export function PricesLevelsTab({
  values,
  onChange,
  errors,
  item,
  baseUom,
  canEdit,
  canViewCost,
  canViewRates,
  disabled,
  shelfLife,
  onShelfLifeChange,
  shelfLifeError,
  kitchens,
}: PricesLevelsTabProps) {
  const [categories, setCategories] = useState<CategoriesState>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const unit = baseUom.trim() ? unitLabel(baseUom.trim()) : 'base unit';
  const levels = item?.levels;

  useEffect(() => {
    let ignore = false;
    listItemCategories()
      .then(list => {
        if (!ignore) setCategories({ status: 'live', categories: list });
      })
      .catch((error: unknown) => {
        if (!ignore) setCategories({ status: 'error', message: describeMasterError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [retry]);

  // Active categories, plus the item's own one even when it was switched off (it keeps its items, 4.2).
  const categoryOptions =
    categories.status === 'live'
      ? categories.categories
          .filter(category => category.active || category.id === values.category_id)
          .map(category => ({ value: category.id, label: category.active ? category.name : `${category.name} (inactive)` }))
      : values.category_id && item?.category_name
        ? [{ value: values.category_id, label: item.category_name }]
        : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <Select
            label="Category"
            placeholder={categories.status === 'loading' ? 'Loading categories…' : 'No category'}
            options={categoryOptions}
            value={values.category_id}
            onChange={event => onChange('category_id', event.target.value)}
            hint={
              categories.status === 'error'
                ? `Could not load categories: ${categories.message}`
                : 'Categories are kept in Catalog Settings → Categories.'
            }
            error={errors.category_id}
            disabled={disabled || !canEdit || categories.status !== 'live'}
          />
          {categories.status === 'error' ? (
            <button
              type="button"
              onClick={() => {
                setCategories({ status: 'loading' });
                setRetry(token => token + 1);
              }}
              className="self-start text-xs font-semibold text-action hover:underline"
            >
              Retry loading categories
            </button>
          ) : null}
        </div>
        {canViewCost ? (
          <Input
            label={`Default price (Rs per ${unit})`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="Not set"
            value={values.default_price}
            onChange={event => onChange('default_price', event.target.value)}
            hint="Used as the cost until the first receipt gives an average."
            error={errors.default_price}
            disabled={disabled || !canEdit}
          />
        ) : null}
      </div>

      {levels && (canViewCost || canViewRates) ? (
        <dl aria-label="Prices" className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {canViewCost ? (
            <PriceTile label={`Avg cost / ${unit}`}>
              <ItemCostText levels={levels} />
            </PriceTile>
          ) : null}
          {canViewRates ? (
            <>
              <PriceTile label={`Last price / ${unit}`}>{rateText(levels.last_rate)}</PriceTile>
              <PriceTile label={`Min price / ${unit}`}>{rateText(levels.min_rate)}</PriceTile>
              <PriceTile label={`Max price / ${unit}`}>{rateText(levels.max_rate)}</PriceTile>
            </>
          ) : null}
        </dl>
      ) : null}

      <fieldset className="flex min-w-0 flex-col gap-3 rounded-card border border-line p-3.5">
        <legend className="px-1 text-xs font-semibold text-ink">Stock levels ({unit})</legend>
        <KitchenLevels
          unit={unit}
          store={{ values, errors, stock: levels?.store_stock, onChange }}
          kitchens={item?.kitchen_levels ?? []}
          values={kitchens?.values ?? {}}
          errors={kitchens?.errors ?? {}}
          onChange={(locationId, field, value) => kitchens?.onChange(locationId, field, value)}
          disabled={disabled || !canEdit}
        />
        {levels ? <LevelsBar levels={levels} values={values} unit={unit} /> : null}
        <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          Alert se neeche = Low; reorder par ya neeche = order karne ki had; order max tak bharta hai. Stores = sab stores aur un ke
          freezers ka kul stock. Kitchen = us ka apna stock, freezer samet. Khali chhorein to us jagah ki khabar nahi aati.
          {canEdit ? '' : ' Only someone who may edit items can change them.'}
        </p>
      </fieldset>

      {shelfLife ? (
        canEdit && onShelfLifeChange ? (
          <fieldset className="flex flex-col gap-3 rounded-card border border-line p-3.5">
            <legend className="px-1 text-xs font-semibold text-ink">Shelf life</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Input
                label="Shelf life"
                inputMode="numeric"
                autoComplete="off"
                placeholder="None"
                value={shelfLife.value}
                onChange={event => onShelfLifeChange({ ...shelfLife, value: event.target.value })}
                hint={shelfLife.unit ? `1 to ${SHELF_LIFE_MAX[shelfLife.unit]}.` : 'Empty = no shelf life.'}
                error={shelfLifeError}
                disabled={disabled}
              />
              <Select
                label="Unit"
                options={[{ value: '', label: 'No unit' }, ...SHELF_LIFE_UNITS.map(unitCode => ({ value: unitCode, label: SHELF_LIFE_UNIT_LABELS[unitCode] }))]}
                value={shelfLife.unit}
                onChange={event => onShelfLifeChange({ ...shelfLife, unit: event.target.value as ShelfLifeUnit | '' })}
                disabled={disabled}
              />
            </div>
            <p className="flex gap-2 text-xs leading-[17px] text-ink-muted">
              <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
              &quot;Use before&quot; on the expiry label = made at + shelf life.
            </p>
          </fieldset>
        ) : (
          <p className="text-[13px] text-ink" data-testid="shelf-life-text">
            Shelf life: {shelfLifeText(item?.shelf_life_value, item?.shelf_life_unit)}
          </p>
        )
      ) : null}

      {item && canViewCost ? <CostHistoryTable itemId={item.id} unit={unit} /> : null}
    </div>
  );
}

function rateText(value: string | null | undefined) {
  if (!value) return <span className="text-ink-muted">—</span>;
  const formatted = formatRs(value);
  return <span title={formatted.full}>{formatted.text}</span>;
}

function PriceTile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-canvas-sunken px-3 py-2.5">
      <dt className="truncate text-[11.5px] font-semibold text-ink-muted">{label}</dt>
      <dd className="truncate text-[15px] font-semibold tabular-nums text-ink">{children}</dd>
    </div>
  );
}

/**
 * Store stock against the typed levels — a picture only (no rule is drawn
 * from it). Scale: the largest of stock and the levels.
 */
function LevelsBar({ levels, values, unit }: { levels: ItemLevels; values: PricesLevelsValues; unit: string }) {
  const stock = Math.max(Number(levels.store_stock) || 0, 0);
  const marks = (
    [
      ['Alert', values.alert_qty, 'bg-danger-600'],
      ['Reorder', values.reorder_qty, 'bg-warning-600'],
      ['Max', values.max_qty, 'bg-ink-muted'],
    ] as const
  )
    .map(([label, text, colour]) => ({ label, value: Number(text.trim()), colour, set: text.trim() !== '' }))
    .filter(mark => mark.set && Number.isFinite(mark.value) && mark.value >= 0);
  const scale = Math.max(stock, ...marks.map(mark => mark.value), 1);
  const percent = (value: number) => `${Math.min((value / scale) * 100, 100)}%`;
  return (
    <div className="flex flex-col gap-1.5" data-testid="levels-bar">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-ink-muted">In store now</span>
        <span className="flex items-center gap-2">
          <span className="font-semibold tabular-nums text-ink">
            {formatQuantity(levels.store_stock).text} {unit}
          </span>
          <StockStatusBadge status={levels.status} />
        </span>
      </div>
      <div className="relative h-2 rounded-full bg-canvas-sunken" aria-hidden="true">
        <div className="h-2 rounded-full bg-action" style={{ width: percent(stock) }} />
        {marks.map(mark => (
          <span
            key={mark.label}
            title={`${mark.label} ${mark.value} ${unit}`}
            className={`absolute -top-1 h-4 w-0.5 rounded ${mark.colour}`}
            style={{ left: percent(mark.value) }}
          />
        ))}
      </div>
      {marks.length > 0 ? (
        <p className="flex flex-wrap gap-3 text-[11px] text-ink-muted">
          {marks.map(mark => (
            <span key={mark.label} className="flex items-center gap-1">
              <span className={`h-2 w-0.5 rounded ${mark.colour}`} />
              {mark.label}
            </span>
          ))}
        </p>
      ) : null}
    </div>
  );
}
