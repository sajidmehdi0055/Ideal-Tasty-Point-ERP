import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState, ErrorState, getButtonClassName, LoadingState, LoadMore, NoAccessState } from '../../design-system/components';
import { ReceiptTextIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan, useCurrentUser } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatTime } from '../../lib/format';
import { useLiveRows } from '../../lib/live';
import { appendNew } from '../../lib/paging';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { getMyAccount } from './api';
import { balanceWords, EntryCard } from './account-ui';
import { paisaOr0 } from './cash';
import { recall, remember } from './memory';
import { ACCOUNT_TEXT } from './messages';
import { describeMoneyError } from './money-errors';
import type { AccountView, CashEntry } from './types';
import { Banner } from './ui';

export const MY_ACCOUNT_PAGE_SIZE = 50;

interface Shown {
  view: AccountView;
  entries: CashEntry[];
  nextCursor: string | null;
}

type Status = { kind: 'loading' } | { kind: 'live' } | { kind: 'error'; message: string; offline: boolean; notFound: boolean };

/**
 * 13.1 My account (`/buy/account`, purchaser.account.own): one request (8.4)
 * for the balance and the first page; the balance in words, the entries
 * newest first with their running balance, "Load more". A PURCHASER_ACCOUNT
 * event (no figures on the stream, 10.1) reads the account again with one
 * request. When the server cannot be reached the last account read stays on
 * screen with the PUR-1 banner (memory only, nothing stored).
 */
export function MyAccountPage() {
  const can = useCan();
  if (!can('purchaser.account.own')) return <NoAccessState title="No access to the cash account" who="" message={NO_PERMISSION_MESSAGE} />;
  return <MyAccount canExpense={can('purchaser.expense.record')} />;
}

function MyAccount({ canExpense }: { canExpense: boolean }) {
  const user = useCurrentUser();
  const memoryKey = `account:${user.id}`;
  const [shown, setShown] = useState<Shown | null>(() => recall<Shown>(memoryKey)?.value ?? null);
  const [loadedAt, setLoadedAt] = useState<string | null>(() => recall<Shown>(memoryKey)?.at ?? null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle');
  const [token, setToken] = useState(0);
  const loadId = useRef(0);

  useEffect(() => {
    let ignore = false;
    const id = ++loadId.current;
    getMyAccount(null, MY_ACCOUNT_PAGE_SIZE)
      .then(page => {
        if (ignore || id !== loadId.current) return;
        const next: Shown = { view: page.view, entries: page.view.entries, nextCursor: page.nextCursor };
        const at = new Date();
        remember(memoryKey, next, at);
        setShown(next);
        setLoadedAt(at.toISOString());
        setMore('idle');
        setStatus({ kind: 'live' });
      })
      .catch((error: unknown) => {
        if (ignore) return;
        const offline = error instanceof ApiError && (error.code === 'NETWORK_ERROR' || error.status === 0);
        const notFound = error instanceof ApiError && error.code === 'PURCHASER_NOT_FOUND';
        setStatus({ kind: 'error', offline, notFound, message: describeMoneyError(error) });
      });
    return () => {
      ignore = true;
    };
  }, [memoryKey, token]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useExtraLiveTopics(['PURCHASER_ACCOUNT'], hello => {
    if (hello.fresh) reload();
  });
  useLiveRows('PURCHASER_ACCOUNT', {
    onData: event => {
      // The stream sends only this purchaser's own account to him (10.2); a stray id is ignored.
      if (event.id === user.id) reload();
    },
    onReset: reload,
  });

  function loadMore() {
    if (!shown?.nextCursor || more === 'loading') return;
    const id = loadId.current;
    setMore('loading');
    getMyAccount(shown.nextCursor, MY_ACCOUNT_PAGE_SIZE)
      .then(page => {
        if (id !== loadId.current) return;
        setShown(current => (current ? { ...current, entries: appendNew(current.entries, page.view.entries), nextCursor: page.nextCursor } : current));
        setMore('idle');
      })
      .catch(() => {
        if (id === loadId.current) setMore('error');
      });
  }

  if (status.kind === 'error' && status.notFound) {
    return (
      <div className="rounded-card border border-line bg-canvas">
        <EmptyState icon={<ReceiptTextIcon />} title={ACCOUNT_TEXT.title} message={ACCOUNT_TEXT.noAccount} />
      </div>
    );
  }
  if (!shown) {
    if (status.kind === 'error') {
      return (
        <div className="rounded-card border border-line bg-canvas">
          <ErrorState message={status.message} onRetry={reload} />
        </div>
      );
    }
    return (
      <div className="rounded-card border border-line bg-canvas">
        <LoadingState label={ACCOUNT_TEXT.loading} rows={3} />
      </div>
    );
  }

  const balance = paisaOr0(shown.view.balance);
  const tone = balance > 0n ? 'text-ink' : balance < 0n ? 'text-danger-700' : 'text-success-700';
  return (
    <div className="flex flex-col gap-3">
      {status.kind === 'error' ? (
        status.offline ? (
          <Banner>{ACCOUNT_TEXT.offline(loadedAt ? formatTime(loadedAt) : '')}</Banner>
        ) : (
          <Banner tone="danger">{status.message}</Banner>
        )
      ) : null}
      <section aria-label="Balance" className="flex flex-col gap-3 rounded-card border border-line bg-canvas px-4 py-4 shadow-card">
        <p className={`text-[24px] font-extrabold leading-tight tabular-nums ${tone}`} data-testid="account-balance">
          {balanceWords(shown.view.balance)}
        </p>
        {canExpense ? (
          <Link to="/buy/account/expense" className={getButtonClassName({ className: 'min-h-11 self-start' })}>
            {ACCOUNT_TEXT.addExpense}
          </Link>
        ) : null}
      </section>
      <h2 className="px-1 text-[13px] font-bold text-ink-secondary">{ACCOUNT_TEXT.entries}</h2>
      {shown.entries.length === 0 ? (
        <div className="rounded-card border border-line bg-canvas">
          <EmptyState icon={<ReceiptTextIcon />} title={ACCOUNT_TEXT.entries} message={ACCOUNT_TEXT.empty} />
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5" aria-label={ACCOUNT_TEXT.entries}>
          {shown.entries.map(entry => (
            <EntryCard key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
      {shown.nextCursor ? <LoadMore noun="entries" state={more} onLoadMore={loadMore} /> : null}
    </div>
  );
}
