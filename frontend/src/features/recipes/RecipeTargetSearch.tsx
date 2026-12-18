import { useEffect, useState } from 'react';
import { SearchField } from '../../design-system/components';
import { useDebouncedValue } from '../../lib/paging';
import { listRecipes } from './api';
import { describeRecipeError, targetTitle } from './messages';
import type { RecipeListRow, RecipeTargetKind } from './types';

/**
 * Search of the sizes (or add-ons) that have a recipe in force:
 * `listRecipes({ kind, state: DONE, search })`. Used by "Copy from…"
 * (contract 5.4) and by the food wastage entry (mahir-5.5-wastage-contract 5).
 */
export function RecipeTargetSearch({
  kind,
  chosen,
  onChoose,
  excludeTargetId,
  searchLabel = 'Search recipes',
  listLabel = 'Recipes to copy',
  disabled = false,
}: {
  kind: RecipeTargetKind;
  chosen: RecipeListRow | null;
  onChoose: (row: RecipeListRow) => void;
  excludeTargetId?: string | undefined;
  searchLabel?: string;
  listLabel?: string;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const [answer, setAnswer] = useState<{ key: string; rows: RecipeListRow[]; error?: string } | null>(null);
  const key = `${kind}:${term}`;

  useEffect(() => {
    let ignore = false;
    listRecipes({ kind, state: 'DONE', search: term || undefined, limit: 20 }).then(
      page => {
        if (!ignore) setAnswer({ key, rows: page.rows.filter(row => row.target.id !== excludeTargetId && row.active_version) });
      },
      (reason: unknown) => {
        if (!ignore) setAnswer({ key, rows: [], error: describeRecipeError(reason) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [kind, term, key, excludeTargetId]);

  const rows = answer?.key === key ? answer.rows : [];

  return (
    <div className="flex flex-col gap-2">
      <SearchField label={searchLabel} placeholder="Item, size or code" value={search} disabled={disabled} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} />
      <ul aria-label={listLabel} className="flex max-h-60 flex-col overflow-y-auto rounded-control border border-line">
        {answer?.key !== key ? <li className="px-3 py-2 text-[13px] text-ink-muted">Searching…</li> : null}
        {answer?.key === key && answer.error ? <li role="alert" className="px-3 py-2 text-[13px] text-danger-700">{answer.error}</li> : null}
        {answer?.key === key && !answer.error && rows.length === 0 ? <li className="px-3 py-2 text-[13px] text-ink-muted">No recipe matches.</li> : null}
        {rows.map(row => (
          <li key={row.target.id}>
            <button
              type="button"
              aria-pressed={chosen?.target.id === row.target.id}
              disabled={disabled}
              onClick={() => onChoose(row)}
              className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] ${
                chosen?.target.id === row.target.id ? 'bg-primary-50 font-semibold text-ink' : 'text-ink hover:bg-canvas-muted'
              }`}
            >
              <span>{targetTitle(row.target)}</span>
              <span className="text-xs text-ink-muted">
                v{row.active_version?.version_no} · {row.active_version?.uses_no_stock ? 'uses no stock' : `${row.active_version?.line_count} items`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
