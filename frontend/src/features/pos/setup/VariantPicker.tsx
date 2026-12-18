import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../../design-system/components';
import { PlusIcon } from '../../../design-system/icons';
import { listPlaces } from '../api';
import { describePosError } from '../messages';
import type { VariantRow } from '../types';
import { ErrorBanner, URDU_FONT_STACK } from './shared';

const ALL_PAGE = 500;

type VariantsState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: VariantRow[] };

/** Mahir 3.1 (D-3): the active variants of the branch, read once when the picker is first opened. */
function useActiveVariants(enabled: boolean): VariantsState {
  const [state, setState] = useState<VariantsState>({ status: 'loading' });
  useEffect(() => {
    if (!enabled) return undefined;
    let ignore = false;
    listPlaces('variants', { active: true, limit: ALL_PAGE }).then(
      result => {
        if (!ignore) setState({ status: 'live', rows: result.rows });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [enabled]);
  return state;
}

/**
 * Mahir 3.1 (mahir-3.1-variants-categories-contract.md D-3; approved design): "+ Add size from variants". Opens a
 * list of the active variants; picking one hands it to `onPick`, which adds a size whose name and Urdu name are
 * COPIED from the variant (and sends its `variant_id`). A name the item already has cannot be picked again.
 */
export function AddSizeFromVariants({
  usedNames,
  disabled,
  onPick,
}: {
  usedNames: readonly string[];
  disabled?: boolean;
  onPick: (variant: VariantRow) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const state = useActiveVariants(asked);
  const used = new Set(usedNames.map(name => name.trim().toLowerCase()));

  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => {
            setAsked(true);
            setOpen(value => !value);
          }}
        >
          <PlusIcon className="h-4 w-4" />
          Add size from variants
        </Button>
      </div>
      {open ? (
        <div
          role="group"
          aria-label="Variants"
          className="flex flex-col gap-2 rounded-control border border-line bg-canvas-sunken p-3"
          onKeyDown={event => {
            if (event.key === 'Escape') setOpen(false);
          }}
        >
          {state.status === 'loading' ? <p className="text-[13px] text-ink-muted">Loading the variants…</p> : null}
          {state.status === 'error' ? <ErrorBanner>{`Couldn't load the variants: ${state.message}`}</ErrorBanner> : null}
          {state.status === 'live' && state.rows.length === 0 ? (
            <p className="text-[13px] text-ink-secondary">
              No active variants yet.{' '}
              <Link to="/pos-setup/variants" className="font-semibold text-ink underline">
                Add them under Variants
              </Link>
              .
            </p>
          ) : null}
          {state.status === 'live' && state.rows.length > 0 ? (
            <>
              <p className="text-[12.5px] text-ink-muted">Pick a variant: its name and Urdu name are copied into a new size.</p>
              <div className="flex flex-wrap gap-1.5">
                {state.rows.map(variant => {
                  const taken = used.has(variant.name.trim().toLowerCase());
                  return (
                    <Button
                      key={variant.id}
                      size="sm"
                      variant="secondary"
                      disabled={taken}
                      title={taken ? 'The item already has a size with this name' : undefined}
                      aria-label={`Add size ${variant.name}${taken ? ' (already added)' : ''}`}
                      onClick={() => {
                        onPick(variant);
                        setOpen(false);
                      }}
                    >
                      {variant.name}
                      {variant.name_ur ? (
                        <span dir="rtl" lang="ur" className="text-ink-secondary" style={{ fontFamily: URDU_FONT_STACK }}>
                          {variant.name_ur}
                        </span>
                      ) : null}
                    </Button>
                  );
                })}
              </div>
            </>
          ) : null}
          <div>
            <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
