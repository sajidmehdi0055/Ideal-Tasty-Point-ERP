import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { FormField } from '../../design-system/components';
import { ChevronDownIcon } from '../../design-system/icons';

export interface ChooserOption {
  value: string;
  label: string;
  /** Heading above the options of the same group; options must come grouped. Also searched. */
  group?: string;
}

/**
 * A field to choose one of a list already on the screen, by typing a part of its name (Mahir 7.2). The other pickers of
 * the app ask the server for items; this one only filters `options`.
 */
export function SearchChooser({ label, options, value, placeholder, onChange }: {
  label: string;
  options: readonly ChooserOption[];
  /** The chosen option's value, '' for none. */
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  /** What is being typed; null = nothing, the field shows the chosen option. */
  const [text, setText] = useState<string | null>(null);
  const [active, setActive] = useState(-1);

  const chosen = options.find(option => option.value === value);
  const words = (text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = options.filter(option => {
    const target = `${option.label} ${option.group ?? ''}`.toLowerCase();
    return words.every(word => target.includes(word));
  });
  const optionId = (index: number) => `${listId}-${index}`;

  function show(index: number) {
    setActive(index);
    // The list is on the screen by then (it may only just have opened).
    requestAnimationFrame(() => listRef.current?.querySelector(`[id="${optionId(index)}"]`)?.scrollIntoView?.({ block: 'nearest' }));
  }

  function openList() {
    if (open) return;
    // An empty field to type in; the chosen name stays as its placeholder and the whole list is offered.
    setText('');
    setOpen(true);
    show(found.findIndex(option => option.value === value));
  }

  function close() {
    setOpen(false);
    setText(null);
  }

  function choose(option: ChooserOption) {
    close();
    if (option.value !== value) onChange(option.value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openList();
      else if (found.length > 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        show(active < 0 ? (step === 1 ? 0 : found.length - 1) : (active + step + found.length) % found.length);
      }
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      const option = found[active];
      if (option) choose(option);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    }
  }

  return (
    <FormField label={label}>
      {({ id }) => (
        <div className="relative">
          <input
            id={id}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && found[active] ? optionId(active) : undefined}
            autoComplete="off"
            placeholder={chosen?.label ?? placeholder}
            value={text ?? chosen?.label ?? ''}
            onChange={event => {
              // Typed behind the chosen name (the field was not opened first): only what was typed is searched.
              const behind = text === null && chosen !== undefined && event.target.value.startsWith(chosen.label);
              const typed = behind ? event.target.value.slice(chosen.label.length) : event.target.value;
              setText(typed);
              setOpen(true);
              setActive(typed.trim() ? 0 : -1);
            }}
            // Reached with Tab, the chosen name is selected, so typing replaces it.
            onFocus={event => event.target.select()}
            onClick={openList}
            onKeyDown={handleKeyDown}
            onBlur={close}
            className="h-10 w-full rounded-control border border-line-strong bg-canvas pl-3 pr-9 text-[13px] text-ink text-ellipsis outline-none transition-colors placeholder:text-ink-muted focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
          />
          <ChevronDownIcon className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-ink-secondary" />
          {open ? (
            <div
              // Keep focus in the field while choosing with the mouse.
              onMouseDown={event => event.preventDefault()}
              className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-control border border-line bg-canvas shadow-modal"
            >
              <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="max-h-72 overflow-y-auto py-1">
                {found.flatMap((option, index) => [
                  option.group && option.group !== found[index - 1]?.group ? (
                    <li key={`group-${option.group}`} role="presentation" className="bg-canvas-sunken px-3 py-1.5 text-xs font-semibold text-ink-secondary">
                      {option.group}
                    </li>
                  ) : null,
                  <li
                    key={option.value}
                    id={optionId(index)}
                    role="option"
                    aria-selected={option.value === value}
                    onClick={() => choose(option)}
                    onMouseEnter={() => setActive(index)}
                    className={`cursor-pointer px-3 py-2 text-[13px] text-ink ${option.value === value ? 'font-semibold' : ''} ${index === active ? 'bg-canvas-hover' : ''}`}
                  >
                    {option.label}
                  </li>,
                ])}
              </ul>
              {found.length === 0 ? (
                <p role="status" className="px-3 py-2 text-xs text-ink-muted">
                  Nothing matches “{(text ?? '').trim()}”.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </FormField>
  );
}
