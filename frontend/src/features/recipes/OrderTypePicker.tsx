import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Checkbox } from '../../design-system/components';
import { ORDER_TYPE_LABELS, ORDER_TYPES, type OrderType } from '../pos/order-types';
import { fitsOrderType, normaliseOrderTypes, orderTypesText } from './line-order-types';
import { quantityLabel, totalCost, totalText } from './lines';
import type { Money } from './types';

/**
 * Mahir 5.1 (mahir-5.1-packing-order-type-contract.md 1.5): the order-type
 * chip of a recipe line ("All" grey, chosen types blue), its picker ("Sab
 * order types" / "Sirf yeh:" with the five POS order types, Car Service
 * included even while switched off) and the "Ready par kya kam hoga" card.
 */

export function OrderTypeChip({ types }: { types: readonly OrderType[] | null | undefined }) {
  const chosen = normaliseOrderTypes(types);
  return <Badge tone={chosen === null ? 'neutral' : 'info'}>{orderTypesText(chosen)}</Badge>;
}

interface CellProps {
  lineNo: number;
  value: OrderType[] | null;
  onChange: (value: OrderType[] | null) => void;
  editable: boolean;
  disabled?: boolean;
  error?: string | undefined;
}

/** The chip; when editable a button that opens the picker under it. */
export function OrderTypeCell({ lineNo, value, onChange, editable, disabled = false, error }: CellProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!editable) return <OrderTypeChip types={value} />;
  const only = value !== null;
  const toggle = (type: OrderType, checked: boolean) => {
    const current = value ?? [];
    onChange(ORDER_TYPES.filter(entry => (entry === type ? checked : current.includes(entry))));
  };
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={`Order types, line ${lineNo}: ${orderTypesText(value)}`}
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
        disabled={disabled}
        className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-50"
      >
        <OrderTypeChip types={value} />
      </button>
      {error ? <p role="alert" className="mt-1 text-xs font-medium text-danger-600">{error}</p> : null}
      {open ? (
        <div
          role="group"
          aria-label={`Line ${lineNo}: kis order type par kam ho?`}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          className="mt-1 flex w-52 flex-col gap-2 rounded-card border border-line bg-canvas p-3 shadow-dropdown"
        >
          <p className="text-[12px] font-semibold text-ink">Line {lineNo}: kis order type par kam ho?</p>
          <label className="flex items-center gap-2 text-[13px] text-ink">
            <input type="radio" name={`order-types-${lineNo}`} checked={!only} onChange={() => onChange(null)} className="h-4 w-4 accent-action" />
            Sab order types
          </label>
          <label className="flex items-center gap-2 text-[13px] text-ink">
            <input type="radio" name={`order-types-${lineNo}`} checked={only} onChange={() => onChange([])} className="h-4 w-4 accent-action" />
            Sirf yeh:
          </label>
          {only ? (
            <div className="flex flex-col gap-1.5 pl-5">
              {ORDER_TYPES.map(type => (
                <Checkbox key={type} label={ORDER_TYPE_LABELS[type]} checked={value.includes(type)} onChange={checked => toggle(type, checked)} />
              ))}
            </div>
          ) : null}
          <Button size="xs" variant="secondary" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export interface PreviewRow {
  key: string;
  name: string;
  baseUom: string;
  base: bigint | null;
  orderTypes: OrderType[] | null;
  rate: Money | null | undefined;
}

/** "Ready par kya kam hoga": per order type, the lines Ready would deduct and (with rates) their cost. */
export function ReadyPreview({ rows, showCost }: { rows: PreviewRow[]; showCost: boolean }) {
  const [tab, setTab] = useState<OrderType>('DINE_IN');
  const used = rows.filter(row => fitsOrderType(row.orderTypes, tab));
  return (
    <section aria-label="Ready par kya kam hoga" className="flex flex-col gap-2 rounded-card border border-line bg-canvas p-3">
      <h2 className="text-[14px] font-bold text-ink">Ready par kya kam hoga</h2>
      <div role="tablist" aria-label="Order type" className="flex flex-wrap gap-1">
        {ORDER_TYPES.map(type => (
          <button
            key={type}
            type="button"
            role="tab"
            aria-selected={tab === type}
            onClick={() => setTab(type)}
            className={`rounded-full border px-2 py-0.5 text-[12px] font-semibold ${tab === type ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink-secondary hover:text-ink'}`}
          >
            {ORDER_TYPE_LABELS[type]}
          </button>
        ))}
      </div>
      <ul role="tabpanel" aria-label={`Ready for ${ORDER_TYPE_LABELS[tab]}`} className="flex flex-col text-[13px]" data-testid="ready-preview">
        {used.map(row => (
          <li key={row.key} className="flex justify-between gap-2 border-b border-line py-1">
            <span className="text-ink">{row.name}</span>
            <span className="tabular-nums text-ink-secondary">{row.base !== null ? quantityLabel(row.base, row.baseUom) : '—'}</span>
          </li>
        ))}
        {used.length === 0 ? <li className="py-1 text-ink-muted">Nothing is deducted for {ORDER_TYPE_LABELS[tab]}.</li> : null}
      </ul>
      {showCost && used.length > 0 ? (
        <p className="flex justify-between text-[13px] font-semibold text-ink" data-testid="ready-preview-cost">
          <span>Cost per plate</span>
          <span>{totalText(totalCost(used.map(row => ({ base: row.base, rate: row.rate }))))}</span>
        </p>
      ) : null}
    </section>
  );
}
