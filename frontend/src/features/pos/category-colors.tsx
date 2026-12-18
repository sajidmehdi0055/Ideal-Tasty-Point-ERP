import { CATEGORY_COLORS, type CategoryColor } from './types';

/**
 * Mahir 3.1 (mahir-3.1-variants-categories-contract.md D-6): the 10 category colour keys, their names and their
 * theme colours (`--itp-cat-*` in styles/index.css, Light and Dark). A colour is never shown alone: the mark
 * carries the colour's name (visible in the picker, as a tooltip and for screen readers in lists).
 */
export const CATEGORY_COLOR_LABEL: Record<CategoryColor, string> = {
  red: 'Red',
  orange: 'Orange',
  amber: 'Amber',
  green: 'Green',
  teal: 'Teal',
  blue: 'Blue',
  indigo: 'Indigo',
  purple: 'Purple',
  pink: 'Pink',
  grey: 'Grey',
};

/** Literal class names (Tailwind only generates classes it can see in the source). */
const SWATCH_CLASS: Record<CategoryColor, string> = {
  red: 'bg-cat-red',
  orange: 'bg-cat-orange',
  amber: 'bg-cat-amber',
  green: 'bg-cat-green',
  teal: 'bg-cat-teal',
  blue: 'bg-cat-blue',
  indigo: 'bg-cat-indigo',
  purple: 'bg-cat-purple',
  pink: 'bg-cat-pink',
  grey: 'bg-cat-grey',
};

/** A server value outside the 10 keys (an older or newer server) shows as no colour. */
export function categoryColorOf(value: string | null | undefined): CategoryColor | null {
  return value && (CATEGORY_COLORS as readonly string[]).includes(value) ? (value as CategoryColor) : null;
}

/** A small round colour mark with the colour's name for screen readers and as a tooltip; nothing for no colour. */
export function CategoryColorMark({ color, className = 'h-2.5 w-2.5' }: { color: string | null | undefined; className?: string }) {
  const key = categoryColorOf(color);
  if (!key) return null;
  const label = CATEGORY_COLOR_LABEL[key];
  return (
    <span className="inline-flex shrink-0 items-center" title={`Colour: ${label}`} data-testid="category-color-mark" data-color={key}>
      <span aria-hidden="true" className={`inline-block rounded-full ring-2 ring-canvas ${SWATCH_CLASS[key]} ${className}`} />
      <span className="sr-only">Colour: {label}</span>
    </span>
  );
}

/** "Colour" choice of the category form: None + the 10 colours, each with its name (a radio group). */
export function CategoryColorPicker({ value, onChange, disabled }: { value: CategoryColor | null; onChange: (next: CategoryColor | null) => void; disabled?: boolean }) {
  const options: { key: CategoryColor | null; label: string }[] = [{ key: null, label: 'None' }, ...CATEGORY_COLORS.map(key => ({ key, label: CATEGORY_COLOR_LABEL[key] }))];
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 text-[13px] font-semibold text-ink">Colour</legend>
      <div role="radiogroup" aria-label="Colour" className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
        {options.map(option => {
          const checked = option.key === value;
          return (
            <button
              key={option.label}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              onClick={() => onChange(option.key)}
              className={`flex h-8 items-center gap-2 rounded-control border px-2 text-left text-[12.5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50 ${
                checked ? 'border-action bg-canvas-hover font-semibold text-ink' : 'border-line text-ink-secondary hover:bg-canvas-hover'
              }`}
            >
              {option.key ? (
                <span aria-hidden="true" className={`h-3 w-3 shrink-0 rounded-full ${SWATCH_CLASS[option.key]}`} />
              ) : (
                <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full border border-dashed border-line-strong" />
              )}
              {option.label}
            </button>
          );
        })}
      </div>
      <p className="text-[12px] text-ink-muted">Shown as a small mark on the category list and on the Counter&apos;s category tab.</p>
    </fieldset>
  );
}
