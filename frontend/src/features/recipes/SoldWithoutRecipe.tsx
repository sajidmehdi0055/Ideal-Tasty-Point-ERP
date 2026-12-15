import { useEffect, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, EmptyState, ErrorState, LoadingState, Select } from '../../design-system/components';
import { CircleCheckIcon, InfoIcon } from '../../design-system/icons';
import { useCan } from '../../lib/auth';
import { formatDateTime } from '../../lib/format';
import { presetRange, RangePicker, rangeQuery, type RangeChoice } from '../stock/sales-usage/range';
import { listSoldWithoutRecipe } from './api';
import { describeRecipeError, SOLD_KIND_LABELS } from './messages';
import type { SoldWithoutRecipe as SoldAnswer, SoldWithoutRecipeRow } from './types';

type Kind = '' | 'NO_RECIPE' | 'NO_LOCATION';
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; value: SoldAnswer };

const KIND_OPTIONS = [
  { value: '', label: 'All reasons' },
  { value: 'NO_RECIPE', label: SOLD_KIND_LABELS.NO_RECIPE },
  { value: 'NO_LOCATION', label: SOLD_KIND_LABELS.NO_LOCATION },
];

/**
 * "Sold without recipe" (docs/engineering/pos-6-contract.md 7.1, 11; R-89):
 * the third tab of Recipes (`?tab=sold`). Sizes and add-ons that were made
 * Ready but deducted nothing — no recipe in force, or the department had no
 * stock location linked. Range Today / 7 days (default) / custom ≤ 31 days,
 * reason filter, "Show fixed" (off by default: a target with a recipe in force
 * now is hidden, P6-7). A row opens the target's recipe (read-only without
 * `recipe.manage`). The page itself needs `recipe.view`.
 *
 * `onDefaultTotal`: the answer's `total_lines` whenever the default filters
 * are shown, so the tab badge follows what the tab shows.
 */
export function SoldWithoutRecipe({ onDefaultTotal }: { onDefaultTotal?: (total: number) => void }) {
  const can = useCan();
  const mayEdit = can('recipe.manage');
  const navigate = useNavigate();
  const [range, setRange] = useState<RangeChoice>(() => presetRange('WEEK'));
  const [kind, setKind] = useState<Kind>('');
  const [showFixed, setShowFixed] = useState(false);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const query = rangeQuery(range);
  const rangeError = 'error' in query ? query.error : undefined;
  const key = JSON.stringify({ range, kind, showFixed });

  useEffect(() => {
    const { range: chosen, kind: reason, showFixed: fixed } = JSON.parse(key) as { range: RangeChoice; kind: Kind; showFixed: boolean };
    const span = rangeQuery(chosen);
    if ('error' in span) return undefined;
    let ignore = false;
    // The rows on screen stay while the next answer is read (no full reload).
    listSoldWithoutRecipe({ ...span, kind: reason || undefined, include_fixed: fixed }).then(
      value => {
        if (ignore) return;
        setLoad({ status: 'live', value });
        if (chosen.preset === 'WEEK' && !reason && !fixed) onDefaultTotal?.(value.total_lines);
      },
      (error: unknown) => {
        if (!ignore) setLoad({ status: 'error', message: describeRecipeError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [key, token, onDefaultTotal]);

  const open = (row: SoldWithoutRecipeRow) => navigate(`/stock/recipes/${encodeURIComponent(row.target_id)}`);
  function onKeyDown(event: KeyboardEvent<HTMLTableRowElement>, row: SoldWithoutRecipeRow) {
    if (event.key === 'Enter') open(row);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const sibling = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling;
      if (sibling instanceof HTMLElement) sibling.focus();
    }
  }

  let body;
  if (rangeError) body = null;
  else if (load.status === 'loading') body = <LoadingState label="Loading sales without recipe…" rows={4} />;
  else if (load.status === 'error') body = <ErrorState title="Couldn't load sales without recipe" message={load.message} onRetry={() => setToken(value => value + 1)} />;
  else if (load.value.rows.length === 0) {
    body = (
      <EmptyState
        icon={<CircleCheckIcon />}
        title="Nothing sold without a recipe"
        message={
          showFixed
            ? kind
              ? 'Nothing in this range matches the reason chosen.'
              : 'Every Ready line in this range reduced stock.'
            : 'Sizes and add-ons that have a recipe in force now are hidden; tick “Show fixed” to see them too.'
        }
      />
    );
  } else {
    const { rows, total_lines } = load.value;
    body = (
      <div className="flex flex-col gap-2">
        <p className="text-[13px] text-ink-secondary" data-testid="sold-total">
          <strong className="text-ink">{total_lines}</strong> Ready {total_lines === 1 ? 'line' : 'lines'} reduced no stock · {rows.length} {rows.length === 1 ? 'size or add-on' : 'sizes and add-ons'}
        </p>
        <div className="overflow-x-auto rounded-card border border-line bg-canvas">
          <table className="w-full border-collapse text-[13px]" aria-label="Sold without recipe">
            <thead>
              <tr className="border-b border-line bg-canvas-sunken text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">
                <th className="px-4 py-2">Item</th>
                <th className="px-3 py-2">Size / add-on</th>
                <th className="px-3 py-2">Department</th>
                <th className="px-3 py-2">Reason</th>
                <th className="px-3 py-2 text-right">Lines</th>
                <th className="px-3 py-2 text-right">Quantity</th>
                <th className="px-3 py-2">First sold</th>
                <th className="px-3 py-2">Last sold</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr
                  key={`${row.kind}:${row.target_kind}:${row.target_id}`}
                  tabIndex={0}
                  onClick={() => open(row)}
                  onKeyDown={event => onKeyDown(event, row)}
                  className="cursor-pointer border-b border-line hover:bg-canvas-hover focus-visible:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  data-testid={`sold-row-${row.kind}-${row.target_id}`}
                  aria-label={`${mayEdit ? 'Open recipe' : 'View recipe'}: ${row.item_name} · ${row.size_name}`}
                >
                  <td className="px-4 py-2 font-semibold text-ink">{row.item_name}</td>
                  <td className="px-3 py-2 text-ink">
                    {row.size_name}
                    {row.target_kind === 'ADDON' ? <span className="ml-1.5 text-[11.5px] text-ink-muted">(add-on)</span> : null}
                  </td>
                  <td className="px-3 py-2 text-ink-secondary">{row.department_name ?? '—'}</td>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1.5">
                      <Badge tone={row.kind === 'NO_RECIPE' ? 'danger' : 'warning'} dot>
                        {SOLD_KIND_LABELS[row.kind]}
                      </Badge>
                      {row.has_recipe_now ? <Badge tone="success">Has a recipe now</Badge> : null}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.lines}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{row.quantity}</td>
                  <td className="px-3 py-2 text-ink-secondary">{formatDateTime(row.first_at)}</td>
                  <td className="px-3 py-2 text-ink-secondary">{formatDateTime(row.last_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="flex gap-1.5 text-xs text-ink-muted">
          <InfoIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          <span>
            These lines were made Ready but reduced no stock: the size or add-on had no recipe in force, or its department had no stock location
            linked. A recipe added later does not change past sales.
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="sold-without-recipe">
      <div className="flex flex-wrap items-end gap-3">
        <RangePicker value={range} onChange={setRange} error={rangeError} />
        <div className="w-[210px]">
          <Select label="Reason" options={KIND_OPTIONS} value={kind} onChange={event => setKind(event.target.value as Kind)} />
        </div>
        <label className="flex h-10 items-center gap-2 text-[13px] font-semibold text-ink">
          <input type="checkbox" checked={showFixed} onChange={event => setShowFixed(event.target.checked)} className="h-4 w-4 accent-action" />
          Show fixed
        </label>
      </div>
      {body}
    </div>
  );
}
