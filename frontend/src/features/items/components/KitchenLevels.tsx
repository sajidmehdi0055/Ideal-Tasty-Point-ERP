import { useId } from 'react';
import { formatQuantity } from '../../../lib/format';
import type { ItemKitchenLevel } from '../types';
import type { LevelErrors, LevelField, LevelValues, PricesLevelsErrors, PricesLevelsValues } from '../validation';

/** The store fields keep their 4.1 names; a kitchen's field adds the kitchen: "Alert quantity, Pizza". */
const FIELDS: { field: LevelField; head: string; name: string }[] = [
  { field: 'alert_qty', head: 'Alert', name: 'Alert quantity' },
  { field: 'reorder_qty', head: 'Reorder', name: 'Reorder quantity' },
  { field: 'max_qty', head: 'Max', name: 'Max quantity' },
];

interface KitchenLevelsProps {
  unit: string;
  /** The stores' own levels and stock (4.1); stock undefined = not visible to this user. */
  store: { values: PricesLevelsValues; errors: PricesLevelsErrors; stock: string | undefined; onChange: (field: LevelField, value: string) => void };
  /** Mahir 6.9: the active kitchens the user may see, by name; none without stock.view or on a new item. */
  kitchens: ItemKitchenLevel[];
  values: Record<string, LevelValues>;
  errors: Record<string, LevelErrors | undefined>;
  onChange: (locationId: string, field: LevelField, value: string) => void;
  disabled: boolean;
}

/**
 * The stock levels of an item, one row per place (Mahir 6.9, docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 6): the
 * total of the stores first, then every kitchen with its own stock and its own optional alert, reorder and max.
 */
export function KitchenLevels({ unit, store, kitchens, values, errors, onChange, disabled }: KitchenLevelsProps) {
  const stockText = (stock: string | null | undefined) => (stock === null || stock === undefined ? '–' : `${formatQuantity(stock).text} ${unit}`);
  return (
    <div className="overflow-x-auto">
      <table aria-label="Levels" className="w-full min-w-[520px] text-left text-[13px]">
        <thead className="border-b border-line-strong text-[12px] font-bold text-ink-muted">
          <tr>
            <th scope="col" className="py-2 pr-2">Jagah</th>
            <th scope="col" className="px-2 py-2 text-right">Abhi stock</th>
            {FIELDS.map(({ field, head }) => <th key={field} scope="col" className="px-2 py-2 text-right">{head}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          <tr>
            <th scope="row" className="py-2 pr-2 font-bold text-ink">Stores (dono ka kul)</th>
            <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{stockText(store.stock)}</td>
            {FIELDS.map(({ field, name }) => (
              <LevelCell key={field} label={name} value={store.values[field]} error={store.errors[field]} disabled={disabled} onChange={value => store.onChange(field, value)} />
            ))}
          </tr>
          {kitchens.map(kitchen => (
            <tr key={kitchen.location_id}>
              <th scope="row" className="py-2 pr-2 font-bold text-ink">{kitchen.location_name}</th>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{stockText(kitchen.stock)}</td>
              {FIELDS.map(({ field, name }) => (
                <LevelCell
                  key={field}
                  label={`${name}, ${kitchen.location_name}`}
                  value={values[kitchen.location_id]?.[field] ?? ''}
                  error={errors[kitchen.location_id]?.[field]}
                  disabled={disabled}
                  onChange={value => onChange(kitchen.location_id, field, value)}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface LevelCellProps {
  label: string;
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}

function LevelCell({ label, value, error, disabled, onChange }: LevelCellProps) {
  const id = useId();
  return (
    <td className="px-2 py-2 text-right align-top">
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        placeholder="Khali"
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        className={`h-10 w-[90px] rounded-control border px-2.5 text-right text-[13px] font-bold tabular-nums text-ink outline-none placeholder:font-normal placeholder:text-ink-muted focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted disabled:text-ink-muted ${error ? 'border-danger-600' : 'border-line-strong'}`}
      />
      {error ? (
        <p id={id} role="alert" className="ml-auto mt-1 max-w-[150px] text-xs font-medium text-danger-600">
          {error}
        </p>
      ) : null}
    </td>
  );
}
