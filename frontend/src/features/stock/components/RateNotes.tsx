/** Where the rate of a stored wastage / production line came from; PURCHASE = the rule before the one average rate (PKQ-313). */
export type RateSource = 'PURCHASE' | 'BATCH_RECIPE' | 'AVERAGE' | 'DEFAULT';

/** Small text under the Rs of a stored line; the average, the normal case, says nothing. */
const SOURCE_NOTES: Partial<Record<RateSource, string>> = {
  PURCHASE: 'purana: aakhri khareed ka rate',
  DEFAULT: 'default price',
  BATCH_RECIPE: 'batch recipe',
};

export function RateSourceNote({ source }: { source: RateSource | null | undefined }) {
  const note = source ? SOURCE_NOTES[source] : undefined;
  return note ? <span className="block text-[11.5px] font-normal text-ink-muted">{note}</span> : null;
}

/** Why an amount is missing and what to do (fix-average-cost-and-item-list-contract.md 9, Q-2). `stored`: the line was saved without one. */
export function NoRateNote({ stored = false, className = '' }: { stored?: boolean; className?: string }) {
  return (
    <p className={`text-[12px] font-normal text-ink-muted ${className}`} data-testid="no-rate-note">
      {stored
        ? 'Rate nahi: us waqt is cheez ki receiving ya default price nahi thi, is liye raqam nahi.'
        : 'Rate nahi: receiving ya default price chahiye (batch ki cheez ke liye poori batch recipe bhi chalegi).'}
    </p>
  );
}
