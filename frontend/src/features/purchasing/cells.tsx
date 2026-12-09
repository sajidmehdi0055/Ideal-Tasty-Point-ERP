import { formatQuantity } from '../../lib/format';
import { formatRate } from './format';

/** A rate (decimal string): at most 3 decimals shown, the full value in the title when rounded. */
export function RateText({ value, unit }: { value: string; unit?: string | undefined }) {
  const rate = formatRate(value);
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums">
      <span title={rate.full !== rate.text ? rate.full : undefined} className="font-semibold text-ink">
        {rate.text}
      </span>
      {unit ? <span className="text-[12.5px] font-medium text-ink-muted">/ {unit}</span> : null}
    </span>
  );
}

/** A count of packs: "12.5 BAG". */
export function PackQuantity({ value, unit }: { value: string; unit: string | undefined }) {
  const quantity = formatQuantity(value);
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums">
      <span title={quantity.full !== quantity.text ? quantity.full : undefined} className="font-semibold text-ink">
        {quantity.text}
      </span>
      {unit ? <span className="text-[12.5px] font-medium text-ink-muted">{unit}</span> : null}
    </span>
  );
}
