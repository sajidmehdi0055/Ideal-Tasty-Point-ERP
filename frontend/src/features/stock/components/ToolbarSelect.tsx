import { ChevronDownIcon } from '../../../design-system/icons';

interface ToolbarSelectProps<T extends string> {
  /** Accessible name (the toolbar has no visible label). */
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}

/** Compact filter select for a table toolbar (same look as the Movements "All types" filter). */
export function ToolbarSelect<T extends string>({ label, value, options, onChange, className = '' }: ToolbarSelectProps<T>) {
  return (
    <div className={`relative flex h-9 items-center ${className}`}>
      <select
        aria-label={label}
        value={value}
        onChange={event => onChange(event.target.value as T)}
        className="h-full w-full appearance-none truncate rounded-control border border-line-strong bg-canvas py-0 pl-3 pr-8 text-[13px] font-medium text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
      >
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-secondary" />
    </div>
  );
}
