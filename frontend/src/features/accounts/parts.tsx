import type { ReactNode } from 'react';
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
            Saal aur mahine kholein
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
