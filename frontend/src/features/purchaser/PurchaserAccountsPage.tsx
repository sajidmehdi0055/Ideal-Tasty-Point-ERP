import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ActiveStatusBadge,
  Button,
  EmptyState,
  ErrorState,
  LoadingState,
  LoadMore,
  NoAccessState,
  PageIntro,
  useToast,
} from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { UsersIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { formatDateTime } from '../../lib/format';
import { useLiveRows } from '../../lib/live';
import { appendNew } from '../../lib/paging';
import { useMediaQuery } from '../../lib/use-media-query';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { getAccount, listAccounts, type AccountDetail } from './api';
import { AdjustDialog, GiveAdvanceDialog, SettleDialog, type AccountTarget } from './account-dialogs';
import { BalanceValue, entrySource, entryTitle, SignedAmount } from './account-ui';
import { balanceRs, paisaOr0, rs } from './cash';
import { formatDay } from './format';
import { ACCOUNTS_TEXT, ADJUST_TEXT, ADVANCE_TEXT, ENTRY_KIND_TEXT_MANAGER, SETTLE_TEXT } from './messages';
import { describeMoneyError } from './money-errors';
import type { AccountRow, CashEntry, CashEntryKind, MoneyResult } from './types';

/**
 * 13.2 Purchaser accounts (`/purchaser-accounts`, purchaser.account.view_all)
 * and one account (`/purchaser-accounts/:userId`). Give advance, Settle and
 * Adjust open their dialogs; a save updates the screen from its own answer or
 * one re-read (ADR-0021), and a PURCHASER_ACCOUNT event (no figures, 10.1)
 * re-reads with one request.
 */
const LIST_COLUMNS: ColumnDef[] = [
  { id: 'name', label: ACCOUNTS_TEXT.name, required: true, minWidth: 150, defaultWidth: 200 },
  { id: 'active', label: ACCOUNTS_TEXT.active, minWidth: 90, defaultWidth: 100 },
  { id: 'balance', label: ACCOUNTS_TEXT.balance, required: true, minWidth: 130, defaultWidth: 160, align: 'right' },
  { id: 'lastEntry', label: ACCOUNTS_TEXT.lastEntry, minWidth: 140, defaultWidth: 170 },
  { id: 'lastSettlement', label: ACCOUNTS_TEXT.lastSettlement, minWidth: 140, defaultWidth: 170 },
  { id: 'actions', label: '', required: true, minWidth: 200, defaultWidth: 240 },
];

const ENTRY_COLUMNS: ColumnDef[] = [
  { id: 'date', label: ACCOUNTS_TEXT.date, required: true, minWidth: 110, defaultWidth: 150 },
  { id: 'kind', label: ACCOUNTS_TEXT.kind, required: true, minWidth: 180, defaultWidth: 260 },
  { id: 'details', label: ACCOUNTS_TEXT.details, minWidth: 160, defaultWidth: 240 },
  { id: 'amount', label: ACCOUNTS_TEXT.amount, required: true, minWidth: 110, defaultWidth: 130, align: 'right' },
  { id: 'balanceAfter', label: ACCOUNTS_TEXT.runningBalance, minWidth: 120, defaultWidth: 140, align: 'right' },
];

const KINDS: CashEntryKind[] = ['ADVANCE', 'PURCHASE', 'PURCHASE_CANCELLED', 'EXPENSE', 'RETURNED', 'PAID_TO_PURCHASER', 'ADJUSTMENT'];

type Dialog = { kind: 'advance' | 'settle' | 'adjust'; target: AccountTarget; balance: string } | null;

interface AccountPermissions {
  canHand: boolean;
  canDrawer: boolean;
  canSettle: boolean;
}

function useAccountPermissions(): AccountPermissions {
  const can = useCan();
  return {
    canHand: can('purchaser.advance.give'),
    canDrawer: can('purchaser.advance.drawer') && can('pos.cash.inout'),
    canSettle: can('purchaser.account.settle'),
  };
}

function AccountDialogs({
  dialog,
  perms,
  onDone,
  onBalanceChanged,
  onClose,
}: {
  dialog: Dialog;
  perms: AccountPermissions;
  onDone: (dialog: NonNullable<Dialog>, result: MoneyResult) => void;
  onBalanceChanged: () => void;
  onClose: () => void;
}) {
  if (!dialog) return null;
  if (dialog.kind === 'advance') {
    return <GiveAdvanceDialog purchaser={dialog.target} canHand={perms.canHand} canDrawer={perms.canDrawer} onDone={result => onDone(dialog, result)} onClose={onClose} />;
  }
  if (dialog.kind === 'settle') {
    return <SettleDialog purchaser={dialog.target} balance={dialog.balance} onDone={result => onDone(dialog, result)} onBalanceChanged={onBalanceChanged} onClose={onClose} />;
  }
  return <AdjustDialog purchaser={dialog.target} onDone={result => onDone(dialog, result)} onClose={onClose} />;
}

function doneToast(dialog: NonNullable<Dialog>, result: MoneyResult): string {
  if (dialog.kind === 'advance') return ADVANCE_TEXT.given(dialog.target.name);
  if (dialog.kind === 'settle') return result.view === 'FULL' && result.settlement ? SETTLE_TEXT.saved(result.settlement.settlement_number) : SETTLE_TEXT.save;
  return ADJUST_TEXT.saved;
}

// --- List -----------------------------------------------------------------------------------------------

export function PurchaserAccountsPage() {
  const can = useCan();
  if (!can('purchaser.account.view_all')) {
    return <NoAccessState title="You don't have access to Purchaser accounts" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <AccountsList />;
}

type ListState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: AccountRow[] };

function AccountsList() {
  const toast = useToast();
  const navigate = useNavigate();
  const perms = useAccountPermissions();
  const isWide = useMediaQuery('(min-width: 768px)');
  const settings = useTableSettings('purchaser-accounts', LIST_COLUMNS);
  const [state, setState] = useState<ListState>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);

  useEffect(() => {
    let ignore = false;
    listAccounts().then(
      rows => {
        if (!ignore) setState({ status: 'live', rows });
      },
      (error: unknown) => {
        // A failed re-read keeps the rows on screen.
        if (!ignore) setState(current => (current.status === 'live' ? current : { status: 'error', message: describeMoneyError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [token]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useExtraLiveTopics(['PURCHASER_ACCOUNT'], hello => {
    if (hello.fresh) reload();
  });
  useLiveRows('PURCHASER_ACCOUNT', { onData: reload, onReset: reload });

  function done(current: NonNullable<Dialog>, result: MoneyResult) {
    setDialog(null);
    toast.success({ title: doneToast(current, result) });
    if (result.view === 'FULL') {
      setState(list =>
        list.status === 'live'
          ? {
              status: 'live',
              rows: list.rows.map(row =>
                row.purchaser_id === current.target.id
                  ? {
                      ...row,
                      balance: result.balance,
                      entry_count: row.entry_count + 1,
                      last_entry_at: result.entry.created_at,
                      ...(result.settlement ? { last_settlement_at: result.settlement.created_at } : {}),
                    }
                  : row,
              ),
            }
          : list,
      );
    } else reload();
  }

  const actions = (row: AccountRow): ReactNode => {
    const target = { id: row.purchaser_id, name: row.purchaser_name };
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {(perms.canHand || perms.canDrawer) && row.active ? (
          <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'advance', target, balance: row.balance })}>
            {ACCOUNTS_TEXT.giveAdvance}
          </Button>
        ) : null}
        {perms.canSettle ? (
          <Button size="sm" variant="secondary" disabled={paisaOr0(row.balance) === 0n} onClick={() => setDialog({ kind: 'settle', target, balance: row.balance })}>
            {ACCOUNTS_TEXT.settle}
          </Button>
        ) : null}
      </span>
    );
  };

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label={ACCOUNTS_TEXT.loading} rows={3} />;
  else if (state.status === 'error') body = <ErrorState message={state.message} onRetry={reload} />;
  else if (state.rows.length === 0) body = <EmptyState icon={<UsersIcon />} title={ACCOUNTS_TEXT.title} message={ACCOUNTS_TEXT.empty} />;
  else if (isWide) {
    body = (
      <DataTable settings={settings} ariaLabel={ACCOUNTS_TEXT.title}>
        {state.rows.map(row => (
          <DataRow key={row.purchaser_id} data-testid={`account-row-${row.purchaser_id}`}>
            {settings.isVisible('name') ? (
              <DataCell title={row.purchaser_name}>
                <Link to={`/purchaser-accounts/${row.purchaser_id}`} className="font-semibold text-ink hover:underline">
                  {row.purchaser_name}
                </Link>
              </DataCell>
            ) : null}
            {settings.isVisible('active') ? (
              <DataCell>
                <ActiveStatusBadge active={row.active} />
              </DataCell>
            ) : null}
            {settings.isVisible('balance') ? (
              <DataCell numeric>
                <BalanceValue value={row.balance} />
              </DataCell>
            ) : null}
            {settings.isVisible('lastEntry') ? <DataCell>{row.last_entry_at ? formatDateTime(row.last_entry_at) : ACCOUNTS_TEXT.never}</DataCell> : null}
            {settings.isVisible('lastSettlement') ? <DataCell>{row.last_settlement_at ? formatDateTime(row.last_settlement_at) : ACCOUNTS_TEXT.never}</DataCell> : null}
            {settings.isVisible('actions') ? <DataCell>{actions(row)}</DataCell> : null}
          </DataRow>
        ))}
      </DataTable>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2">
        {state.rows.map(row => (
          <li key={row.purchaser_id} className="flex flex-col gap-2 rounded-card border border-line bg-canvas px-4 py-3" data-testid={`account-row-${row.purchaser_id}`}>
            <span className="flex items-center justify-between gap-2">
              <button type="button" className="font-bold text-ink hover:underline" onClick={() => navigate(`/purchaser-accounts/${row.purchaser_id}`)}>
                {row.purchaser_name}
              </button>
              <BalanceValue value={row.balance} />
            </span>
            <span className="text-[12.5px] text-ink-muted">
              {row.active ? ACCOUNTS_TEXT.active : ACCOUNTS_TEXT.inactive} · {ACCOUNTS_TEXT.lastEntry}: {row.last_entry_at ? formatDateTime(row.last_entry_at) : ACCOUNTS_TEXT.never}
            </span>
            {actions(row)}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title={ACCOUNTS_TEXT.title} description={ACCOUNTS_TEXT.description} />
      <section aria-label={ACCOUNTS_TEXT.title} className={isWide ? 'rounded-card border border-line bg-canvas shadow-card' : 'flex flex-col gap-3'}>
        {body}
      </section>
      <AccountDialogs dialog={dialog} perms={perms} onDone={done} onBalanceChanged={reload} onClose={() => setDialog(null)} />
    </div>
  );
}

// --- Detail ---------------------------------------------------------------------------------------------

export function PurchaserAccountDetailPage() {
  const can = useCan();
  const { userId = '' } = useParams<{ userId: string }>();
  if (!can('purchaser.account.view_all')) {
    return <NoAccessState title="You don't have access to Purchaser accounts" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <AccountDetailScreen key={userId} userId={userId} />;
}

type DetailState =
  | { status: 'loading' }
  | { status: 'error'; message: string; notFound: boolean }
  | { status: 'live'; view: AccountDetail; entries: CashEntry[]; nextCursor: string | null; more: 'idle' | 'loading' | 'error' };

function AccountDetailScreen({ userId }: { userId: string }) {
  const toast = useToast();
  const perms = useAccountPermissions();
  const isWide = useMediaQuery('(min-width: 768px)');
  const settings = useTableSettings('purchaser-account-entries', ENTRY_COLUMNS);
  const [kind, setKind] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  const [token, setToken] = useState(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  const loadId = useRef(0);
  const filters = { ...(kind ? { kind } : {}), ...(dateFrom ? { date_from: dateFrom } : {}), ...(dateTo ? { date_to: dateTo } : {}) };
  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    let ignore = false;
    const id = ++loadId.current;
    getAccount(userId, JSON.parse(filterKey) as typeof filters).then(
      page => {
        if (!ignore && id === loadId.current) setState({ status: 'live', view: page.view, entries: page.view.entries, nextCursor: page.nextCursor, more: 'idle' });
      },
      (error: unknown) => {
        if (ignore) return;
        const notFound = error instanceof ApiError && error.code === 'PURCHASER_NOT_FOUND';
        setState(current => (current.status === 'live' && !notFound ? current : { status: 'error', notFound, message: notFound ? ACCOUNTS_TEXT.notFound : describeMoneyError(error) }));
      },
    );
    return () => {
      ignore = true;
    };
  }, [userId, filterKey, token]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  useExtraLiveTopics(['PURCHASER_ACCOUNT'], hello => {
    if (hello.fresh) reload();
  });
  useLiveRows('PURCHASER_ACCOUNT', {
    onData: event => {
      if (event.id === userId) reload();
    },
    onReset: reload,
  });

  function loadMore() {
    if (state.status !== 'live' || !state.nextCursor || state.more === 'loading') return;
    const id = loadId.current;
    const cursor = state.nextCursor;
    setState(current => (current.status === 'live' ? { ...current, more: 'loading' } : current));
    getAccount(userId, { ...filters, cursor }).then(
      page => {
        if (id !== loadId.current) return;
        setState(current => (current.status === 'live' ? { ...current, entries: appendNew(current.entries, page.view.entries), nextCursor: page.nextCursor, more: 'idle' } : current));
      },
      () => {
        if (id === loadId.current) setState(current => (current.status === 'live' ? { ...current, more: 'error' } : current));
      },
    );
  }

  function done(current: NonNullable<Dialog>, result: MoneyResult) {
    setDialog(null);
    toast.success({ title: doneToast(current, result) });
    // One request: the balance, the running balances and the settlements of this account.
    reload();
  }

  if (state.status === 'loading') return <LoadingState label={ACCOUNTS_TEXT.loading} rows={4} />;
  if (state.status === 'error') {
    return (
      <div className="flex flex-col gap-4">
        <Link to="/purchaser-accounts" className="text-[13px] font-semibold text-primary-700 hover:underline">
          {ACCOUNTS_TEXT.back}
        </Link>
        {state.notFound ? <EmptyState icon={<UsersIcon />} title={ACCOUNTS_TEXT.title} message={state.message} /> : <ErrorState message={state.message} onRetry={reload} />}
      </div>
    );
  }

  const { view } = state;
  const target = { id: view.purchaser_id, name: view.purchaser_name };
  const balance = paisaOr0(view.balance);
  const filtered = Boolean(kind || dateFrom || dateTo);
  const selectClass = 'h-9 rounded-control border border-line-strong bg-canvas px-2 text-[13px] text-ink';

  const actions = (
    <div className="flex flex-wrap gap-2">
      {(perms.canHand || perms.canDrawer) && view.active ? (
        <Button variant="secondary" onClick={() => setDialog({ kind: 'advance', target, balance: view.balance })}>
          {ACCOUNTS_TEXT.giveAdvance}
        </Button>
      ) : null}
      {perms.canSettle ? (
        <>
          <Button variant="secondary" disabled={balance === 0n} onClick={() => setDialog({ kind: 'settle', target, balance: view.balance })}>
            {ACCOUNTS_TEXT.settle}
          </Button>
          <Button variant="secondary" onClick={() => setDialog({ kind: 'adjust', target, balance: view.balance })}>
            {ACCOUNTS_TEXT.adjust}
          </Button>
        </>
      ) : null}
    </div>
  );

  let entries: ReactNode;
  if (state.entries.length === 0) {
    entries = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">{filtered ? ACCOUNTS_TEXT.noEntriesFiltered : ACCOUNTS_TEXT.noEntries}</p>;
  } else if (isWide) {
    entries = (
      <DataTable settings={settings} ariaLabel={ACCOUNTS_TEXT.entries} maxHeight="calc(100vh - 420px)">
        {state.entries.map(entry => (
          <DataRow key={entry.id} data-testid={`entry-${entry.id}`}>
            {settings.isVisible('date') ? <DataCell title={formatDateTime(entry.created_at)}>{formatDay(entry.entry_date)}</DataCell> : null}
            {settings.isVisible('kind') ? <DataCell title={entryTitle(entry, true)}>{entryTitle(entry, true)}</DataCell> : null}
            {settings.isVisible('details') ? (
              <DataCell title={[entry.reason, entrySource(entry)].filter(Boolean).join(' · ')}>
                {entry.reason ? <span className="text-ink">{entry.reason} · </span> : null}
                <span className="text-ink-muted">{entrySource(entry)}</span>
              </DataCell>
            ) : null}
            {settings.isVisible('amount') ? (
              <DataCell numeric>
                <SignedAmount value={entry.amount} />
              </DataCell>
            ) : null}
            {settings.isVisible('balanceAfter') ? <DataCell numeric>{balanceRs(entry.balance_after)}</DataCell> : null}
          </DataRow>
        ))}
      </DataTable>
    );
  } else {
    entries = (
      <ul className="flex flex-col divide-y divide-line">
        {state.entries.map(entry => (
          <li key={entry.id} className="flex flex-col gap-0.5 px-4 py-2.5" data-testid={`entry-${entry.id}`}>
            <span className="flex items-center justify-between gap-2">
              <span className="font-semibold text-ink">{entryTitle(entry, true)}</span>
              <SignedAmount value={entry.amount} />
            </span>
            {entry.reason ? <span className="text-[13px] text-ink-secondary">{entry.reason}</span> : null}
            <span className="flex justify-between text-[12.5px] text-ink-muted tabular-nums">
              <span>
                {formatDay(entry.entry_date)} · {entrySource(entry)}
              </span>
              <span>{balanceRs(entry.balance_after)}</span>
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Link to="/purchaser-accounts" className="text-[13px] font-semibold text-primary-700 hover:underline">
        {ACCOUNTS_TEXT.back}
      </Link>
      <PageIntro title={view.purchaser_name} description={view.active ? ACCOUNTS_TEXT.active : ACCOUNTS_TEXT.inactive} actions={actions} />
      <div className="rounded-card border border-line bg-canvas px-[18px] py-4 shadow-card">
        <p className="text-[12.5px] font-semibold text-ink-muted">{ACCOUNTS_TEXT.balance}</p>
        <p className={`text-[26px] font-extrabold tabular-nums ${balance < 0n ? 'text-danger-700' : 'text-ink'}`} data-testid="account-balance">
          {ACCOUNTS_TEXT.balanceText(balance, rs(balance))}
        </p>
      </div>
      <section aria-label={ACCOUNTS_TEXT.entries} className="rounded-card border border-line bg-canvas shadow-card">
        <div className="flex flex-wrap items-end gap-2.5 border-b border-line px-4 py-3">
          <h2 className="mr-auto text-[14px] font-bold text-ink">{ACCOUNTS_TEXT.entries}</h2>
          <select aria-label={ACCOUNTS_TEXT.kind} value={kind} onChange={event => setKind(event.target.value)} className={selectClass}>
            <option value="">{ACCOUNTS_TEXT.allKinds}</option>
            {KINDS.map(value => (
              <option key={value} value={value}>
                {ENTRY_KIND_TEXT_MANAGER[value]}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {ACCOUNTS_TEXT.from}
            <input type="date" aria-label="Entries from" value={dateFrom} onChange={event => setDateFrom(event.target.value)} className={selectClass} />
          </label>
          <label className="flex items-center gap-1.5 text-[12.5px] text-ink-secondary">
            {ACCOUNTS_TEXT.to}
            <input type="date" aria-label="Entries to" value={dateTo} onChange={event => setDateTo(event.target.value)} className={selectClass} />
          </label>
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={() => {
              setKind('');
              setDateFrom('');
              setDateTo('');
            }}>
              {ACCOUNTS_TEXT.clearFilters}
            </Button>
          ) : null}
        </div>
        {entries}
        {state.nextCursor ? <LoadMore noun="entries" state={state.more} onLoadMore={loadMore} /> : null}
      </section>
      <section aria-label={ACCOUNTS_TEXT.settlements} className="rounded-card border border-line bg-canvas shadow-card">
        <h2 className="border-b border-line px-4 py-3 text-[14px] font-bold text-ink">{ACCOUNTS_TEXT.settlements}</h2>
        {view.settlements.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">{ACCOUNTS_TEXT.noSettlements}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {view.settlements.map(settlement => {
              const returned = paisaOr0(settlement.returned_amount);
              return (
                <li key={settlement.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-0.5 px-4 py-2.5 text-[13px]" data-testid={`settlement-${settlement.id}`}>
                  <span className="font-semibold text-ink">{settlement.settlement_number}</span>
                  <span className="text-ink-secondary">
                    {returned > 0n ? `Returned ${rs(returned)}` : `Paid ${rs(settlement.paid_amount)}`} · {balanceRs(settlement.balance_before)} → {balanceRs(settlement.balance_after)}
                  </span>
                  <span className="text-ink-muted">
                    {settlement.settled_by_name} · {formatDateTime(settlement.created_at)}
                    {settlement.note ? ` · ${settlement.note}` : ''}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <AccountDialogs dialog={dialog} perms={perms} onDone={done} onBalanceChanged={reload} onClose={() => setDialog(null)} />
    </div>
  );
}
