import type { KeyboardEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, EmptyState } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { ACCOUNTS_PATHS, NOT_SET_UP_OWNER, NOT_SET_UP_TITLE, STATE_CHIP } from './messages';
import type { EntryState } from './types';

export function EntryStateChip({ state }: { state: EntryState }) {
  const chip = STATE_CHIP[state];
  return <Badge tone={chip.tone}>{chip.label}</Badge>;
}

/** A white card with its heading, as every block of the pictures. */
export function Block({ heading, id, children, actions }: { heading?: string; id?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section aria-labelledby={heading ? id : undefined} className="min-w-0 overflow-hidden rounded-card border border-line bg-canvas shadow-card">
      {heading ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-2.5 pt-3.5">
          <h2 id={id} className="text-base font-bold text-ink">
            {heading}
          </h2>
          {actions}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Before `POST /api/accounts/setup`: nothing to show yet. The Owner gets the way to the set-up. */
export function NotSetUp() {
  const owner = useCan()('accounts.period.reopen');
  return (
    <EmptyState
      title={NOT_SET_UP_TITLE}
      message={NOT_SET_UP_OWNER}
      action={
        owner ? (
          <Link to={ACCOUNTS_PATHS.years} className="text-[13px] font-semibold text-info-700 underline underline-offset-2">
            Years & months kholein
          </Link>
        ) : undefined
      }
    />
  );
}

/** The paragraph under a page, as the pictures. */
export function Footnote({ children }: { children: ReactNode }) {
  return <p className="text-[13.5px] leading-relaxed text-ink-secondary">{children}</p>;
}

/** The tabs of pictures Links and Sort; arrow keys move between them. The page shows the chosen one's content under them. */
export function Tabs<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (options.findIndex(option => option.value === value) + step + options.length) % options.length;
    onChange(options[next]!.value);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap gap-2">
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          tabIndex={value === option.value ? 0 : -1}
          onClick={() => onChange(option.value)}
          className={`min-h-10 rounded-control border px-4 text-[13px] font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
            value === option.value ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A message over a list: what is missing or what to do first. */
export function Notice({ tone, children }: { tone: 'info' | 'warning' | 'danger' | 'success'; children: ReactNode }) {
  const color = { info: 'bg-info-50 text-info-700', warning: 'bg-warning-50 text-warning-700', danger: 'bg-danger-50 text-danger-700', success: 'bg-success-50 text-success-700' }[tone];
  return <div className={`rounded-card px-4 py-3 text-[13.5px] font-semibold leading-relaxed ${color}`}>{children}</div>;
}

/** In the place of names this login may not see. */
export const Hidden = ({ who }: { who: string }) => (
  <p className="border-t border-line px-4 py-3 text-[13px] text-ink-secondary">{who} ke naam yahan nahi dikhte: aap ke login ko {who.toLowerCase()} dekhne ki ijazat nahi.</p>
);
