import type { ReactNode } from 'react';

export type SummaryTileTone = 'default' | 'neutral' | 'info' | 'danger';

export interface SummaryTile {
  id: string;
  label: string;
  /** A link here may cover the whole tile (`after:absolute after:inset-0`, Mahir 4.4): the tile is its positioned box. */
  value: ReactNode;
  note?: ReactNode;
  tone?: SummaryTileTone;
}

const valueTone: Record<SummaryTileTone, string> = {
  default: 'text-ink',
  neutral: 'text-ink-secondary',
  info: 'text-info-600',
  // Mahir 9.1: the tile itself is tinted too (late complaints).
  danger: 'text-danger-700',
};

const COLUMNS = {
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-2 lg:grid-cols-4',
  5: 'sm:grid-cols-3 lg:grid-cols-5',
};

interface SummaryTilesProps {
  tiles: SummaryTile[];
  /** Accessible name for the group, e.g. "Stock summary". */
  ariaLabel?: string;
  /** Desktop columns (default 4); 3 for a screen with three cards (Mahir 5.5 Wastage), 5 for the complaints (Mahir 9.1). */
  columns?: 3 | 4 | 5;
  /** Two tiles beside each other on a phone, where the list under them matters more (Mahir 9.2 Hall abhi, Bookings). */
  phonePairs?: boolean;
}

/** KPI cards: label, big number, one-line note. 4 columns on desktop, 2 on tablet, 1 on mobile. */
export function SummaryTiles({ tiles, ariaLabel = 'Summary', columns = 4, phonePairs = false }: SummaryTilesProps) {
  return (
    <dl aria-label={ariaLabel} className={`grid ${phonePairs || columns === 5 ? 'grid-cols-2' : 'grid-cols-1'} gap-3.5 ${COLUMNS[columns]}`}>
      {tiles.map(tile => (
        <div
          key={tile.id}
          className={`relative flex min-w-0 flex-col gap-0.5 rounded-card border px-[18px] py-4 shadow-card ${tile.tone === 'danger' ? 'border-danger-600/30 bg-danger-50' : 'border-line bg-canvas'}`}
        >
          <dt className={`truncate text-[12.5px] leading-[normal] font-semibold ${tile.tone === 'danger' ? 'text-danger-700' : 'text-ink-muted'}`}>{tile.label}</dt>
          <dd className={`text-[26px] leading-[normal] font-extrabold tabular-nums ${valueTone[tile.tone ?? 'default']}`}>
            {tile.value}
          </dd>
          {tile.note ? <dd className="truncate text-xs leading-[normal] text-ink-muted">{tile.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
