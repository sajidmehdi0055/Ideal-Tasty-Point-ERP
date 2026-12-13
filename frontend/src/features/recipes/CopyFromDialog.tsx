import { useEffect, useState } from 'react';
import { Button, Input, Modal, SearchField } from '../../design-system/components';
import { useDebouncedValue } from '../../lib/paging';
import { getRecipe, listRecipes } from './api';
import { checkMultiplier } from './lines';
import { describeRecipeError, targetTitle } from './messages';
import type { RecipeDetail, RecipeListRow, RecipeTargetKind } from './types';

/**
 * "Copy from…" (contract 5.4, 12.2; owner PKQ-75): pick another size or add-on
 * that has a recipe, optionally a multiplier (0.01 … 100, e.g. ×1.5 from
 * Medium to Large); "Replace lines" fills the editor, which the user checks
 * and saves as an ordinary save (same rules, same approval). Client-side:
 * the source is read with `GET /api/inventory/recipes/:targetId`.
 */
export function CopyFromDialog({
  currentTargetId,
  onApply,
  onClose,
}: {
  currentTargetId: string;
  onApply: (source: RecipeDetail, multiplier: bigint) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<RecipeTargetKind>('SIZE');
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const [answer, setAnswer] = useState<{ key: string; rows: RecipeListRow[]; error?: string } | null>(null);
  const [chosen, setChosen] = useState<RecipeListRow | null>(null);
  const [multiplier, setMultiplier] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const key = `${kind}:${term}`;

  useEffect(() => {
    let ignore = false;
    listRecipes({ kind, state: 'DONE', search: term || undefined, limit: 20 }).then(
      page => {
        if (!ignore) setAnswer({ key, rows: page.rows.filter(row => row.target.id !== currentTargetId && row.active_version) });
      },
      (reason: unknown) => {
        if (!ignore) setAnswer({ key, rows: [], error: describeRecipeError(reason) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [kind, term, key, currentTargetId]);

  const rows = answer?.key === key ? answer.rows : [];
  const checked = checkMultiplier(multiplier);

  async function apply() {
    if (!chosen || 'error' in checked) return;
    setBusy(true);
    setError(undefined);
    try {
      const source = await getRecipe(chosen.target.id);
      if (!source.active) {
        setError('That recipe has no version in force any more. Choose another.');
        return;
      }
      onApply(source, checked.value);
    } catch (reason) {
      setError(describeRecipeError(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      size="medium"
      title="Copy lines from another size"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void apply()} loading={busy} disabled={!chosen || 'error' in checked}>
            Replace lines
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Copy from" className="flex gap-1.5">
          {(['SIZE', 'ADDON'] as const).map(option => (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={kind === option}
              onClick={() => {
                setKind(option);
                setChosen(null);
              }}
              className={`min-h-9 rounded-control border px-3 text-[13px] font-semibold ${
                kind === option ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
              }`}
            >
              {option === 'SIZE' ? 'Sizes' : 'Add-ons'}
            </button>
          ))}
        </div>
        <SearchField label="Search recipes" placeholder="Item, size or code" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} />
        <ul aria-label="Recipes to copy" className="flex max-h-60 flex-col overflow-y-auto rounded-control border border-line">
          {answer?.key !== key ? <li className="px-3 py-2 text-[13px] text-ink-muted">Searching…</li> : null}
          {answer?.key === key && answer.error ? <li role="alert" className="px-3 py-2 text-[13px] text-danger-700">{answer.error}</li> : null}
          {answer?.key === key && !answer.error && rows.length === 0 ? <li className="px-3 py-2 text-[13px] text-ink-muted">No recipe matches.</li> : null}
          {rows.map(row => (
            <li key={row.target.id}>
              <button
                type="button"
                aria-pressed={chosen?.target.id === row.target.id}
                onClick={() => setChosen(row)}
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
        <Input
          label="Multiply quantities by"
          inputMode="decimal"
          value={multiplier}
          onChange={event => setMultiplier(event.target.value)}
          hint="1 copies as is; 1.5 makes every quantity half as much again (e.g. Medium → Large). 0.01 to 100."
          error={'error' in checked ? checked.error : undefined}
        />
        <p className="text-[12.5px] text-ink-secondary">The lines replace the lines in the editor. Check them, then save as usual.</p>
        {error ? <p role="alert" className="text-[13px] font-medium text-danger-700">{error}</p> : null}
      </div>
    </Modal>
  );
}
