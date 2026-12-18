import { useState } from 'react';
import { Button, Input, Modal } from '../../design-system/components';
import { getRecipe } from './api';
import { checkMultiplier } from './lines';
import { describeRecipeError } from './messages';
import { RecipeTargetSearch } from './RecipeTargetSearch';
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
  const [chosen, setChosen] = useState<RecipeListRow | null>(null);
  const [multiplier, setMultiplier] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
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
        <RecipeTargetSearch kind={kind} chosen={chosen} onChoose={setChosen} excludeTargetId={currentTargetId} />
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
