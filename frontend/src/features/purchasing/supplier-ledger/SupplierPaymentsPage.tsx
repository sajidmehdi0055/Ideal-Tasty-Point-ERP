import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, ErrorState, LoadingState, LoadMore, Modal, NoAccessState, PageIntro, SearchField, Select, SummaryTiles, type SummaryTile } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE, ROLE_LABELS } from '../../../lib/auth-types';
import { formatDateTime, karachiToday, plural } from '../../../lib/format';
import { setNavBadge } from '../../../lib/nav-badges';
import { useDebouncedValue, usePagedList } from '../../../lib/paging';
import { periodDates, type PeriodFilter } from '../../stock/purchase-bills/PurchaseBillsPage';
import { formatPlainDate, formatRsText } from '../../stock/receiving/helpers';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, type PaymentMethod } from '../../stock/receiving/types';
import { countedText, methodText, numbersText, partsSummary, stateNote } from '../payment-parts/part-texts';
import { PartsTable } from '../payment-parts/PartsTable';
import { downloadPaymentsCsv, getPayment, listPayments } from './api';
import { useAnswer, useRefetchOnFocus } from './hooks';
import { amountText, describeLedgerError, MONEY_BACK, shortDay, STATE_CHIP } from './messages';
import { ExportButtons, FilterLabel, StateChip, TileButton, TwoLine } from './parts';
import { ChequeButtons, PaymentButtons, usePaymentActions } from './payment-actions';
import { SupplierPaymentDialog } from './SupplierPaymentDialog';
import type { PaymentFilters, PaymentRow, PaymentStateFilter, PaymentSummary, PaymentView } from './types';

export const SUPPLIER_PAYMENTS_PATH = '/supplier-payments';
export const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;

const COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Number', required: true, minWidth: 112, defaultWidth: 120 },
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 112 },
  { id: 'method', label: 'Tareeqa', minWidth: 120, defaultWidth: 260 },
  { id: 'amount', label: 'Rs', required: true, minWidth: 130, defaultWidth: 130, align: 'right' },
  { id: 'by', label: 'Kis ne likha', minWidth: 100, defaultWidth: 130 },
  { id: 'state', label: 'Halat', required: true, minWidth: 178, defaultWidth: 220 },
  { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 130, defaultWidth: 230, resizable: false },
];

const STATES: { value: PaymentStateFilter | ''; label: string }[] = [
  { value: '', label: 'Sab' },
  { value: 'WAITING_APPROVAL', label: STATE_CHIP.WAITING_APPROVAL.label },
  { value: 'CHEQUE_TO_CLEAR', label: STATE_CHIP.CHEQUE_TO_CLEAR.label },
  { value: 'COUNTED', label: STATE_CHIP.COUNTED.label },
  { value: 'REJECTED', label: STATE_CHIP.REJECTED.label },
  { value: 'OPEN', label: 'Sab jo intezar mein hain' },
  { value: 'REVERSAL_WAITING', label: STATE_CHIP.REVERSAL_WAITING.label },
  { value: 'REVERSED', label: STATE_CHIP.REVERSED.label },
  { value: 'BOUNCED', label: STATE_CHIP.BOUNCED.label },
];
/** Still waiting for someone: shown whatever their day, so choosing one of these also opens the dates (visibly). */
const WAITING_STATES: readonly (PaymentStateFilter | '')[] = ['OPEN', 'WAITING_APPROVAL', 'CHEQUE_TO_CLEAR', 'REVERSAL_WAITING'];
const METHODS = [{ value: '', label: 'Sab' }, ...PAYMENT_METHODS.map(value => ({ value, label: PAYMENT_METHOD_LABELS[value] }))];
const PERIODS: { value: PeriodFilter; label: string }[] = [
  { value: 'month', label: 'Is mahina' },
  { value: 'last-month', label: 'Pichla mahina' },
  { value: 'all', label: 'Sab' },
];

/** The two waiting tiles open their entries, whatever their day. */
function tiles(summary: PaymentSummary | null, owner: boolean, show: (state: PaymentStateFilter) => void): SummaryTile[] {
  const rs = (amount: string | undefined) => (amount === undefined ? '' : formatRsText(amount));
  const label = owner ? 'Aap ki OK ka intezar' : 'Owner ki OK ka intezar';
  return [
    {
      id: 'waiting',
      label,
      value: <TileButton label={`${label}: dikhayein`} onClick={() => show('OPEN')}>{summary?.waiting.count ?? '—'}</TileButton>,
      note: summary ? `${rs(summary.waiting.amount)} · ${plural(summary.waiting.count, 'entry', 'entries')}, OK baqi` : '',
    },
    {
      id: 'cheques',
      label: 'Cheque clear hona baqi',
      value: <TileButton label="Cheque clear hona baqi: dikhayein" onClick={() => show('CHEQUE_TO_CLEAR')}>{summary?.cheques.count ?? '—'}</TileButton>,
      note: rs(summary?.cheques.amount),
    },
    { id: 'month', label: 'Is mahine lag gayi', value: rs(summary?.month.amount) || '—', note: summary ? plural(summary.month.count, 'payment', 'payments') : '' },
  ];
}

/** Where the money went or came from, when it is not a plain payment to the supplier. */
const sourceNote = (row: PaymentRow) => (row.source === 'RECEIVING' ? 'Maal lete waqt diya' : row.direction === 'FROM_SUPPLIER' ? MONEY_BACK : null);

/**
 * Supplier payments `/supplier-payments` (Mahir 4.4 contract 7; picture Payments). With `supplier.payment.view` every
 * payment and the receiving cheques, tiles and CSV; with only `supplier.payment.record` (Cashier) the caller's own.
 * The server's `allowed` decides the buttons. `?open=<id>` opens one payment (the notification's link), `?supplier=`
 * shows one supplier's.
 */
export function SupplierPaymentsPage() {
  const can = useCan();
  if (!can('supplier.payment.view') && !can('supplier.payment.record')) {
    return <NoAccessState title="You don't have access to Supplier payments" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Payments />;
}

function Payments() {
  const can = useCan();
  const seesAll = can('supplier.payment.view');
  const owner = can('supplier.payment.approve');
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const supplierId = params.get('supplier');
  const [today] = useState(() => karachiToday());
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<PaymentStateFilter | ''>('');
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [period, setPeriod] = useState<PeriodFilter>('month');
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [writing, setWriting] = useState(false);
  const [detailVersion, setDetailVersion] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const settings = useTableSettings('supplier-payments', COLUMNS);

  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const waitingFilter = WAITING_STATES.includes(status);
  const shownPeriod: PeriodFilter = waitingFilter ? 'all' : period;
  const filters: PaymentFilters = {
    ...(applied ? { search: applied } : {}),
    ...(supplierId ? { supplier_id: supplierId } : {}),
    ...(status ? { state: status } : {}),
    ...(method ? { method } : {}),
    // A waiting entry is shown whatever its day: the month never hides it.
    ...(waitingFilter ? {} : periodDates(period, today)),
  };
  const { state, loadMore, retry, patch } = usePagedList<PaymentRow>(
    JSON.stringify(filters),
    async cursor => {
      const page = await listPayments(filters, cursor ? { limit: PAGE_SIZE, cursor } : { limit: PAGE_SIZE, summary: seesAll });
      if (page.summary) setSummary(page.summary);
      return page;
    },
    describeLedgerError,
  );
  useRefetchOnFocus(retry);
  useEffect(() => {
    if (owner && summary) setNavBadge(SUPPLIER_PAYMENTS_PATH, summary.waiting.count);
  }, [owner, summary]);

  const { act, busy, overlay } = usePaymentActions((saved: PaymentView | null) => {
    if (saved) patch(current => current.map(row => (row.source === saved.source && row.id === saved.id ? saved : row)));
    retry();
    setDetailVersion(value => value + 1);
  });

  function setParam(name: 'open' | 'supplier', value: string | null) {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
  }

  const rows = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const filtered = Boolean(applied || status || method || supplierId || shownPeriod !== 'all');

  function cell(row: PaymentRow, id: string): ReactNode {
    switch (id) {
      case 'number':
        return (
          <DataCell key={id} className="font-bold">
            <TwoLine
              main={
                row.source === 'PAYMENT' ? (
                  <button
                    type="button"
                    onClick={() => setParam('open', row.id)}
                    className="rounded-control underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    {row.number}
                  </button>
                ) : (
                  row.number
                )
              }
              sub={shortDay(row.date)}
            />
          </DataCell>
        );
      case 'supplier':
        return (
          <DataCell key={id} title={row.supplier.name}>
            <TwoLine main={row.supplier.name} sub={sourceNote(row)} />
          </DataCell>
        );
      case 'method':
        return (
          <DataCell key={id} title={[partsSummary(row.parts), numbersText(row)].filter(Boolean).join(' · ')}>
            <TwoLine main={partsSummary(row.parts)} sub={numbersText(row)} />
          </DataCell>
        );
      case 'amount':
        return (
          <DataCell key={id} numeric>
            {amountText(row.amount)}
          </DataCell>
        );
      case 'by':
        return (
          <DataCell key={id} title={row.created_by_name}>
            <TwoLine main={row.created_by_name} sub={ROLE_LABELS[row.created_role] ?? row.created_role} />
          </DataCell>
        );
      case 'state': {
        const note = stateNote(row);
        return (
          <DataCell key={id} title={note ?? undefined}>
            <TwoLine main={<StateChip state={row.state} />} sub={note} />
          </DataCell>
        );
      }
      default:
        return (
          <DataCell key={id} wrap>
            <PaymentButtons row={row} onAction={act} busy={busy} />
          </DataCell>
        );
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Supplier payments aa rahi hain…" rows={6} />;
  else if (state.status === 'error') body = <ErrorState title="Supplier payments nahi khul sakin" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">{filtered ? 'In filters par koi payment nahi.' : 'Abhi koi supplier payment nahi.'}</p>;
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Supplier payments">
        {rows.map(row => (
          <DataRow key={`${row.source}:${row.id}`} data-testid={`payment-${row.number}`}>
            {settings.visibleColumns.map(column => cell(row, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Supplier payments"
        description={seesAll ? 'Har payment mein nazar aata hai ke kaun sa hissa lag gaya aur kaun sa baqi hai.' : 'Aap ki likhi hui supplier payments aur un ki halat.'}
        actions={
          <>
            {seesAll ? (
              <ExportButtons
                download={() => downloadPaymentsCsv(filters)}
                print={
                  state.status === 'live'
                    ? {
                        title: 'Supplier payments',
                        lines: [
                          `Tareekh: ${PERIODS.find(entry => entry.value === shownPeriod)!.label} · Halat: ${STATES.find(entry => entry.value === status)!.label}${applied ? ` · Talash: ${applied}` : ''}`,
                          ...(more ? [`Sirf pehli ${rows.length} payments. Poori list CSV mein hai.`] : []),
                        ],
                        tables: [
                          {
                            columns: [{ label: 'Number' }, { label: 'Tareekh' }, { label: 'Supplier' }, { label: 'Tareeqa' }, { label: 'Rs', right: true }, { label: 'Kis ne likha' }, { label: 'Halat' }],
                            rows: rows.map(row => {
                              const source = sourceNote(row);
                              const note = stateNote(row);
                              return [
                                row.number,
                                formatPlainDate(row.date),
                                source ? `${row.supplier.name} (${source})` : row.supplier.name,
                                methodText(row),
                                amountText(row.amount),
                                row.created_by_name,
                                note ? `${STATE_CHIP[row.state].label} (${note})` : STATE_CHIP[row.state].label,
                              ];
                            }),
                          },
                        ],
                      }
                    : null
                }
              />
            ) : null}
            {can('supplier.payment.record') ? <Button onClick={() => setWriting(true)}>Nayi payment</Button> : null}
          </>
        }
      />
      {seesAll ? <SummaryTiles tiles={tiles(summary, owner, state => setStatus(state))} ariaLabel="Supplier payments ka khulasa" columns={3} /> : null}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1.4fr_1fr_1fr]">
        <FilterLabel label="Talash">
          <SearchField
            ref={searchRef}
            label="Talash"
            placeholder="Supplier, number ya cheque no."
            value={search}
            onChange={event => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            shortcutHint="/"
            maxLength={100}
          />
        </FilterLabel>
        <Select
          label="Halat"
          options={STATES}
          value={status}
          onChange={event => {
            const next = event.target.value as PaymentStateFilter | '';
            setStatus(next);
          }}
        />
        <Select label="Tareeqa" options={METHODS} value={method} onChange={event => setMethod(event.target.value as PaymentMethod | '')} />
        <Select
          label="Tareekh"
          options={PERIODS}
          value={shownPeriod}
          disabled={waitingFilter}
          hint={waitingFilter ? 'Intezar wali har tareekh ki' : undefined}
          onChange={event => setPeriod(event.target.value as PeriodFilter)}
        />
      </form>
      {supplierId ? (
        <p className="flex flex-wrap items-center gap-3 text-[13px] text-ink-secondary">
          Sirf {rows.find(row => row.supplier.id === supplierId)?.supplier.name ?? 'ek supplier'} ki payments.
          <Button size="sm" variant="secondary" onClick={() => setParam('supplier', null)}>
            Sab suppliers dikhayein
          </Button>
        </p>
      ) : null}
      <section aria-label="Supplier payments" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body}
        {more && rows.length > 0 ? <LoadMore noun="payments" state={more} onLoadMore={loadMore} /> : null}
      </section>
      <p className="rounded-control bg-info-50 px-3.5 py-3 text-[13.5px] text-ink">
        <b>Raasta:</b> likhi gayi → Owner ki OK → (cheque ho to clear) → baqaya kam. Owner khud likhe to us ki OK ka qadam nahi hota. Payment hisson mein ho to baqi hisse OK par lagte hain aur cheque apne clear hone par. Cheque bounce ho to us ki raqam baqaya mein rehti hai. Purani payments mein &quot;jagah nahi likhi&quot; nazar aata hai. Maal lete waqt
        diya cheque bhi isi list mein aata hai: us par Owner ki OK nahi lagti, magar baqaya clear hone par hi kam hota hai.
      </p>
      {rows.length > 0 ? (
        <p aria-live="polite" className="text-[13.5px] text-ink-secondary">
          {more ? `Pehli ${rows.length} payments dikh rahi hain, aur bhi hain.` : `${plural(rows.length, 'payment', 'payments')} dikh rahi ${rows.length === 1 ? 'hai' : 'hain'}.`}
        </p>
      ) : null}

      {openId ? <PaymentDetailDialog key={openId} id={openId} version={detailVersion} onAction={act} busy={busy} onClose={() => setParam('open', null)} /> : null}
      {writing ? (
        <SupplierPaymentDialog
          supplierId={supplierId ?? undefined}
          onSaved={() => {
            setWriting(false);
            retry();
          }}
          onClose={() => setWriting(false)}
        />
      ) : null}
      {overlay}
    </div>
  );
}

/** One payment read fresh: who wrote it, every step with its name and time, and the same buttons as its row. */
function PaymentDetailDialog({
  id,
  version,
  onAction,
  busy,
  onClose,
}: {
  id: string;
  /** Goes up after an action: the payment is read again. */
  version: number;
  onAction: Parameters<typeof PaymentButtons>[0]['onAction'];
  busy: string | null;
  onClose: () => void;
}) {
  const { state, value: payment, retry } = useAnswer(`${id}#${version}`, () => getPayment(id));

  const facts: [string, ReactNode][] = payment
    ? [
        ['Supplier', payment.supplier.name],
        ['Kya hua', payment.direction === 'TO_SUPPLIER' ? 'Supplier ko diya' : MONEY_BACK],
        ['Raqam', <b key="amount">{formatRsText(payment.amount)}</b>],
        ['Halat', <StateChip key="state" state={payment.state} />],
        ['Kis ne likha', `${payment.created_by_name} (${ROLE_LABELS[payment.created_role] ?? payment.created_role}) · ${formatDateTime(payment.created_at)}`],
        ...(payment.note ? ([['Note', payment.note]] as [string, ReactNode][]) : []),
      ]
    : [];
  const steps = payment
    ? [
        payment.decision
          ? `${payment.decision.outcome === 'APPROVED' ? 'OK' : 'Radd'}: ${payment.decision.by} · ${formatDateTime(payment.decision.at)}${payment.decision.via_password ? ' · password se' : ''}${payment.decision.reason ? ` · ${payment.decision.reason}` : ''}`
          : null,
        ...payment.parts.map(({ cheque, reference }) =>
          cheque
            ? `Cheque${payment.parts.length > 1 && reference ? ` ${reference}` : ''} ${cheque.outcome === 'CLEARED' ? 'clear' : 'bounce'}: ${cheque.by ?? '–'} · ${formatDateTime(cheque.at)}${cheque.reason ? ` · ${cheque.reason}` : ''}`
            : null,
        ),
        // Several parts may count on different days: each says its own.
        payment.counted_on && payment.parts.length === 1 ? `Baqaya mein lagi: ${formatPlainDate(payment.counted_on)}` : null,
        payment.reversal ? `Ulti entry: ${payment.reversal.by} · ${formatDateTime(payment.reversal.at)} · ${payment.reversal.reason}` : null,
        payment.reversal?.reversed_at ? `Ulti entry lagi: ${formatDateTime(payment.reversal.reversed_at)}` : null,
        ...payment.rejected_reversals.map(
          entry => `Ulti entry radd: ${entry.by} ne mangi (${entry.reason}) · ${entry.decided_by} · ${formatDateTime(entry.decided_at)}${entry.decision_reason ? ` · ${entry.decision_reason}` : ''}`,
        ),
      ].filter(step => step !== null)
    : [];

  return (
    <Modal
      open
      size="wide"
      title={payment ? `${payment.number} · ${formatPlainDate(payment.date)}` : 'Supplier payment'}
      onClose={onClose}
      footer={
        <>
          {payment && (payment.allowed.decide || payment.allowed.decide_reversal || payment.allowed.reverse) ? <PaymentButtons row={payment} onAction={onAction} busy={busy} cheques={false} /> : null}
          <Button variant="secondary" size="sm" className="my-1" onClick={onClose}>
            Wapas
          </Button>
        </>
      }
    >
      {state.status === 'loading' ? <LoadingState label="Payment aa rahi hai…" rows={4} /> : null}
      {state.status === 'error' ? <ErrorState title="Payment nahi khul saki" message={state.message} onRetry={retry} /> : null}
      {payment ? (
        <div className="flex flex-col gap-4 text-[13px]">
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-ink-muted">{label}</dt>
                <dd className="break-words text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <PartsTable
            label="Hisse"
            parts={payment.parts}
            incoming={payment.direction === 'FROM_SUPPLIER'}
            total={payment.parts.length > 1 ? { amount: payment.amount, note: countedText(payment) ?? '' } : undefined}
            actions={part => <ChequeButtons row={payment} part={part} onAction={onAction} busy={busy} named={payment.parts.length > 1} />}
          />
          {steps.length > 0 ? (
            <ol aria-label="Ab tak kya hua" className="flex flex-col gap-1.5 rounded-control bg-canvas-sunken px-3.5 py-3 text-ink-secondary">
              {steps.map(step => (
                <li key={step} className="break-words">
                  {step}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
