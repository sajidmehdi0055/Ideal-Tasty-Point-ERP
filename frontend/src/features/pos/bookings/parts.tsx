import type { ReactNode } from 'react';
import { Button } from '../../../design-system/components';

/** The boards' row of choices (halls, days): one is chosen. */
export function ChoiceChips<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2.5">
      {options.map(option => (
        <Button key={option.value} variant={option.value === value ? 'primary' : 'secondary'} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </Button>
      ))}
    </div>
  );
}

/** What is on screen is from the last good read; the newest one failed. */
export function StaleNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="status" className="rounded-control bg-warning-50 px-3 py-2 text-[13px] font-medium text-warning-700">
      Taaza nahi ho saka, purani halat dikh rahi hai: {error}
    </p>
  );
}

/** A card without a heading bar (the boards' cards). */
export function Panel({ children, className = '', label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <section aria-label={label} className={`min-w-0 rounded-card border border-line bg-canvas p-[18px] shadow-card ${className}`}>
      {children}
    </section>
  );
}
