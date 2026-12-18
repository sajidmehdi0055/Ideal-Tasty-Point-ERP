import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Checkbox } from '../../../design-system/components';
import { Columns3Icon } from '../../../design-system/icons';
import { getLocalStorage, safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';

export interface ChoosableColumn<Id extends string> {
  id: Id;
  label: string;
  /** Shown until the cashier changes the choice on this computer. */
  default: boolean;
}

/**
 * The columns shown in a list, kept per computer (Mahir 2.3: "Is computer par yaad rahega"), as the Categories
 * switch keeps its choice: localStorage through the safe-storage helper; an unreadable or old value falls back to
 * the defaults, and an id the list no longer has is dropped.
 */
export function usePersistedColumns<Id extends string>(storageKey: string, columns: readonly ChoosableColumn<Id>[]): [ReadonlySet<Id>, (next: ReadonlySet<Id>) => void] {
  const [shown, setShown] = useState<ReadonlySet<Id>>(() => {
    const defaults = new Set(columns.filter(column => column.default).map(column => column.id));
    const store = getLocalStorage();
    const raw = store ? safeStorageGet(store, storageKey) : null;
    if (!raw) return defaults;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return defaults;
      const known = new Set<string>(columns.map(column => column.id));
      return new Set(parsed.filter((id): id is Id => typeof id === 'string' && known.has(id)));
    } catch {
      return defaults;
    }
  });
  const change = useCallback(
    (next: ReadonlySet<Id>) => {
      setShown(next);
      const store = getLocalStorage();
      if (store) safeStorageSet(store, storageKey, JSON.stringify(columns.map(column => column.id).filter(id => next.has(id))));
    },
    [columns, storageKey],
  );
  return [shown, change];
}

/** "Columns": a small panel of switches for the list's columns (Esc or a click outside closes it). */
export function ColumnChooser<Id extends string>({
  columns,
  shown,
  onChange,
}: {
  columns: readonly ChoosableColumn<Id>[];
  shown: ReadonlySet<Id>;
  onChange: (next: ReadonlySet<Id>) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={rootRef} className="relative">
      <Button variant="secondary" size="sm" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
        <Columns3Icon className="h-4 w-4" /> Columns
      </Button>
      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label="Columns"
          className="absolute right-0 top-full z-20 mt-1 flex w-56 flex-col gap-1 rounded-card border border-line bg-canvas p-3 shadow-dropdown"
        >
          {columns.map(column => (
            <Checkbox
              key={column.id}
              label={column.label}
              checked={shown.has(column.id)}
              onChange={checked => {
                const next = new Set(shown);
                if (checked) next.add(column.id);
                else next.delete(column.id);
                onChange(next);
              }}
            />
          ))}
          <p className="mt-1 text-[12px] text-ink-muted">Kept on this computer.</p>
        </div>
      ) : null}
    </div>
  );
}
