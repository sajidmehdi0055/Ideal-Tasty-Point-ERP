import { ChevronDownIcon } from '../../../design-system/icons';
import { MOVEMENT_TYPE_LABELS } from '../components/Tags';
import { MOVEMENT_TYPES, type MovementType } from '../types';

interface MovementTypeFilterProps {
  /** '' = all types. */
  value: MovementType | '';
  onChange: (type: MovementType | '') => void;
  className?: string;
}

/**
 * "All types" select on the Movements tab (Figma R6 134:15825). The movements
 * API has no type parameter (only item_id / location_id), so the list is
 * filtered in the browser — see MovementsView.
 */
export function MovementTypeFilter({ value, onChange, className = '' }: MovementTypeFilterProps) {
  return (
    <div className={`relative flex items-center ${className}`}>
      <select
        aria-label="Movement type"
        value={value}
        onChange={event => onChange(event.target.value as MovementType | '')}
        className="h-full w-full appearance-none truncate rounded-control border border-line-strong bg-canvas py-0 pl-3 pr-8 text-[13px] font-medium text-ink outline-none transition-colors focus:border-primary-500 focus:ring-2 focus:ring-primary-100"
      >
        <option value="">All types</option>
        {MOVEMENT_TYPES.map(type => (
          <option key={type} value={type}>
            {MOVEMENT_TYPE_LABELS[type]}
          </option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-secondary" />
    </div>
  );
}
