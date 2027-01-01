import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { unitLabel } from '../../lib/format';
import { listItems } from '../items/api';
import { describeStockError } from '../stock/format';
import type { RecipeLine } from './types';

/** The stock item of an editor line (contract 12.2: code, name, type badge, base unit). */
export interface PickedItem {
  id: string;
  code: string;
  name: string;
  type: RecipeLine['item_type'];
  base_uom: string;
}

export const ITEM_TYPE_SHORT: Record<RecipeLine['item_type'], string> = {
  RAW_MATERIAL: 'Raw',
  WIP_SEMI_FINISHED: 'WIP',
  FINISHED_SELLING_PRODUCT: 'Finished',
  DIRECT_PURCHASE_SALE: 'Direct sale',
};

/** WIP highlighted (R-110: dough, gravy, marinated chicken are the prepared items). */
export function TypeBadge({ type }: { type: RecipeLine['item_type'] }) {
  const wip = type === 'WIP_SEMI_FINISHED';
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-1.5 py-px text-[10.5px] font-bold ${
        wip ? 'bg-primary-600 text-white' : 'bg-canvas-sunken text-ink-secondary'
      }`}
      data-testid={`type-${type}`}
    >
      {ITEM_TYPE_SHORT[type]}
    </span>
  );
}

const LIMIT = 20;
const DELAY_MS = 250;
/** The list's height at most (its `max-h-56` and the status line), to choose below or above the box. */
const LIST_PX = 260;

/**
 * The list's place on the window, under the box (above it near the bottom), followed while the page or the table
 * scrolls: `fixed`, because a table that scrolls sideways (`overflow-x-auto`) also cuts what hangs out below it.
 */
function useListPlace(box: RefObject<HTMLElement | null>, open: boolean): CSSProperties {
  const [place, setPlace] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const rect = box.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom;
      const side = { left: rect.left, width: rect.width };
      setPlace(below < LIST_PX && rect.top > below ? { ...side, bottom: window.innerHeight - rect.top + 4 } : { ...side, top: rect.bottom + 4 });
    };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [box, open]);
  return place;
}

/**
 * Stock item picker of a recipe line: `GET /api/inventory/items?search=&active=true`
 * (only active items; the server stays the guard, 409 RECIPE_ITEM_INACTIVE).
 */
export function RecipeItemPicker({
  value,
  onChange,
  label,
  error,
  disabled = false,
  autoFocus = false,
  excludeId,
  excludeIds,
  accept,
  badgeBelow = false,
}: {
  value: PickedItem | null;
  onChange: (item: PickedItem | null) => void;
  label: string;
  error?: string | undefined;
  disabled?: boolean;
  /** Focus the input when it mounts with true or turns true (a row added with Enter, QA M3). */
  autoFocus?: boolean;
  /** Mahir 5.3: an item not offered (a batch recipe's own output item). */
  excludeId?: string | undefined;
  /** Mahir 5.4: more items not offered (a production's outputs and its other input lines); filtered on display. */
  excludeIds?: readonly string[] | undefined;
  /** Mahir 5.5: only items of these types are offered (wastage: WIP only, or everything but WIP). */
  accept?: ((type: PickedItem['type']) => boolean) | undefined;
  /** The type badge under the box, not beside it: the box keeps the whole width for a long name (recipe editor lines). */
  badgeBelow?: boolean;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);
  const [text, setText] = useState(value ? `${value.name} · ${value.code}` : '');
  const [open, setOpen] = useState(false);
  const place = useListPlace(inputRef, open);
  const [active, setActive] = useState(-1);
  const [answer, setAnswer] = useState<{ term: string; items: PickedItem[]; error?: string } | null>(null);
  const term = value ? '' : text.trim().slice(0, 100);

  useEffect(() => {
    if (!open) return undefined;
    let ignore = false;
    const timer = window.setTimeout(() => {
      listItems({ search: term, active: true, limit: LIMIT })
        .then(page => {
          if (ignore) return;
          setAnswer({
            term,
            items: page.items.filter(item => item.id !== excludeId && (!accept || accept(item.primary_item_type))).map(item => ({ id: item.id, code: item.item_code, name: item.item_name, type: item.primary_item_type, base_uom: item.base_uom })),
          });
        })
        .catch((reason: unknown) => {
          if (!ignore) setAnswer({ term, items: [], error: describeStockError(reason) });
        });
    }, DELAY_MS);
    return () => {
      ignore = true;
      window.clearTimeout(timer);
    };
  }, [open, term, excludeId, accept]);

  const items = answer?.term === term ? (excludeIds?.length ? answer.items.filter(item => !excludeIds.includes(item.id)) : answer.items) : [];
  const status = answer?.term !== term ? 'Searching items…' : answer.error ? answer.error : items.length === 0 ? 'No active item matches.' : null;

  function choose(item: PickedItem) {
    onChange(item);
    setText(`${item.name} · ${item.code}`);
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (items.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(index => (index + step + items.length) % items.length);
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      const item = items[active];
      if (item) choose(item);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <div className="relative">
      <div className={badgeBelow ? 'flex flex-col items-start gap-1' : 'flex items-center gap-1.5'}>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          placeholder="Search stock item…"
          value={text}
          // The chosen item's whole name and code, should the box still be too narrow for them.
          title={value ? text : undefined}
          disabled={disabled}
          onChange={event => {
            setText(event.target.value);
            if (value) onChange(null);
            setActive(-1);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
          onBlur={() => setOpen(false)}
          className={`h-9 w-full min-w-0 rounded-control border bg-canvas px-2.5 text-[13px] text-ink outline-none focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted ${
            error ? 'border-danger-600' : 'border-line-strong'
          }`}
        />
        {value ? <TypeBadge type={value.type} /> : null}
      </div>
      {open ? (
        <div onMouseDown={event => event.preventDefault()} style={place} data-testid="item-list" className="fixed z-20 overflow-hidden rounded-control border border-line bg-canvas shadow-modal">
          <ul id={listId} role="listbox" aria-label="Stock items" className="max-h-56 overflow-y-auto py-1">
            {items.map((item, index) => (
              <li
                key={item.id}
                role="option"
                aria-selected={index === active}
                onClick={() => choose(item)}
                onMouseEnter={() => setActive(index)}
                className={`flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-[13px] ${index === active ? 'bg-canvas-muted' : ''}`}
              >
                <TypeBadge type={item.type} />
                <span className="min-w-0 flex-1 truncate font-medium text-ink">{item.name}</span>
                <span className="shrink-0 text-xs text-ink-muted">
                  {item.code} · {unitLabel(item.base_uom)}
                </span>
              </li>
            ))}
          </ul>
          {status ? <p role="status" className="border-t border-line px-2.5 py-1.5 text-xs text-ink-muted">{status}</p> : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="mt-1 text-xs font-medium text-danger-600">{error}</p> : null}
    </div>
  );
}
