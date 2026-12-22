import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, ErrorState, getButtonClassName, LoadingState, NoAccessState, PageIntro, SearchField, Select, SummaryTiles, type SummaryTile } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useSlashFocus, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { plural } from '../../../lib/format';
import { setNavBadge } from '../../../lib/nav-badges';
import { useDebouncedValue } from '../../../lib/paging';
import { sumMoney } from '../../pos/money';
import { isNegativeQuantity } from '../../stock/quantity';
import { formatPlainDate, formatRsText } from '../../stock/receiving/helpers';
import { PAYMENT_METHOD_LABELS } from '../../stock/receiving/types';
import { SUPPLIER_TYPE_LABELS, type SupplierType } from '../../suppliers/types';
import { downloadBalancesCsv, getBalances } from './api';
import { useAnswer, useRefetchOnFocus } from './hooks';
import { amountText, shortDay } from './messages';
import { ExportButtons, FilterLabel, TwoLine } from './parts';
import { SupplierPaymentDialog } from './SupplierPaymentDialog';
import { SUPPLIER_PAYMENTS_PATH } from './SupplierPaymentsPage';
import type { BalanceFilter, BalanceFilters, BalanceRow, BalancesAnswer } from './types';

export const SEARCH_DEBOUNCE_MS = 250;

const COLUMNS: readonly ColumnDef[] = [
  { id: 'supplier', label: 'Supplier', required: true, minWidth: 140 },
  { id: 'bill', label: 'Aakhri bill', minWidth: 110, defaultWidth: 130 },
  { id: 'payment', label: 'Aakhri payment', minWidth: 130, defaultWidth: 160 },
  { id: 'pending', label: 'Intezar mein', minWidth: 150, defaultWidth: 180 },
  { id: 'balance', label: 'Baqaya (Rs)', required: true, minWidth: 150, defaultWidth: 160, align: 'right' },
  { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 200, defaultWidth: 220, resizable: false },
];

const FILTERS: { value: BalanceFilter; label: string }[] = [
  { value: 'WITH_BALANCE', label: 'Sirf jin ka baqaya hai' },
  { value: 'ALL', label: 'Sab suppliers' },
  { value: 'OWES_US', label: 'Jin se lena hai' },
];
const TYPES = [
  { value: '', label: 'Sab' },
  { value: 'CREDIT', label: SUPPLIER_TYPE_LABELS.CREDIT },
  { value: 'CASH', label: SUPPLIER_TYPE_LABELS.CASH },
];

function tiles(totals: BalancesAnswer['totals']): SummaryTile[] {
  const pendingNote = 'baqaya abhi kam nahi hua';
  return [
    { id: 'we-owe', label: 'Suppliers ko dena hai', value: formatRsText(totals.we_owe), note: plural(totals.we_owe_count, 'supplier', 'suppliers') },
    { id: 'they-owe', label: 'Suppliers se lena hai', value: formatRsText(totals.they_owe.replace('-', '')), note: `${plural(totals.they_owe_count, 'supplier', 'suppliers')} ko zyada diya` },
    { id: 'waiting', label: 'Owner ki OK ka intezar', value: formatRsText(totals.waiting.amount), note: `${plural(totals.waiting.count, 'entry', 'entries')}, OK baqi` },
    { id: 'cheques', label: 'Cheque clear hona baqi', value: formatRsText(totals.cheques.amount), note: `${totals.cheques.count} cheque, ${pendingNote}` },
  ];
}

/** What waits on this supplier: the money (not part of any balance) and "1 OK baqi · 1 cheque". */
function pendingOf(row: BalanceRow): { amount: string; note: string } | null {
  if (row.waiting.count === 0 && row.cheques.count === 0) return null;
  const notes = [row.waiting.count ? `${row.waiting.count} OK baqi` : '', row.cheques.count ? `${row.cheques.count} cheque` : ''];
  return { amount: amountText(sumMoney([row.waiting.amount, row.cheques.amount])), note: notes.filter(Boolean).join(' · ') };
}

const lastPaymentNote = (payment: NonNullable<BalanceRow['last_payment']>) => `${shortDay(payment.date)} · ${PAYMENT_METHOD_LABELS[payment.method]}`;

/** Supplier balances `/supplier-balances` (Mahir 4.4 contract 7; picture Main). Every balance is the server's figure. */
export function SupplierBalancesPage() {
  const can = useCan();
  if (!can('supplier.balance.view')) return <NoAccessState title="You don't have access to Supplier balances" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  return <Balances />;
}

function Balances() {
  const can = useCan();
  const mayPay = can('supplier.payment.record');
  const approver = can('supplier.payment.approve');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<BalanceFilter>('WITH_BALANCE');
  const [type, setType] = useState<SupplierType | ''>('');
  const [paying, setPaying] = useState<{ supplierId?: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef, { onClear: () => setSearch('') });
  const settings = useTableSettings('supplier-balances', COLUMNS);

  const applied = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const filters: BalanceFilters = { filter, ...(type ? { type } : {}), ...(applied ? { search: applied } : {}) };
  const { state, value, retry } = useAnswer(JSON.stringify(filters), () => getBalances(filters));
  useRefetchOnFocus(retry);

  // The tiles are the whole branch (contract 5): they stay while other filters load.
  const [totals, setTotals] = useState<BalancesAnswer['totals'] | null>(null);
  if (value && value.totals !== totals) setTotals(value.totals);
  useEffect(() => {
    if (approver && totals) setNavBadge(SUPPLIER_PAYMENTS_PATH, totals.waiting.count);
  }, [approver, totals]);

  const rows = value?.rows ?? [];
  const pendingTotal = amountText(sumMoney(rows.flatMap(row => [row.waiting.amount, row.cheques.amount])));

  function cell(row: BalanceRow, id: string): ReactNode {
    switch (id) {
      case 'supplier':
        return (
          <DataCell key={id} title={row.supplier.name} className="font-semibold">
            <TwoLine main={row.supplier.name} sub={`${SUPPLIER_TYPE_LABELS[row.supplier.type]}${row.supplier.active ? '' : ' · band'}`} />
          </DataCell>
        );
      case 'bill':
        return <DataCell key={id}>{row.last_bill ? formatPlainDate(row.last_bill.date) : '–'}</DataCell>;
      case 'payment':
        return (
          <DataCell key={id} className="tabular-nums">
            {row.last_payment ? <TwoLine main={amountText(row.last_payment.amount)} sub={lastPaymentNote(row.last_payment)} /> : '–'}
          </DataCell>
        );
      case 'pending': {
        const pending = pendingOf(row);
        return (
          <DataCell key={id} className="tabular-nums">
            {pending ? <TwoLine main={pending.amount} sub={pending.note} /> : '–'}
          </DataCell>
        );
      }
      case 'balance':
        return (
          <DataCell key={id} numeric className="font-bold">
            <TwoLine main={amountText(row.balance)} sub={isNegativeQuantity(row.balance) ? 'Supplier se lena hai' : null} />
          </DataCell>
        );
      default:
        return (
          <DataCell key={id}>
            <span className="flex gap-2">
              <Link
                to={`/supplier-balances/${encodeURIComponent(row.supplier.id)}`}
                aria-label={`Statement: ${row.supplier.name}`}
                className={getButtonClassName({ variant: 'secondary', size: 'sm' })}
              >
                Statement
              </Link>
              {mayPay && row.supplier.active ? (
                <Button size="sm" variant="secondary" onClick={() => setPaying({ supplierId: row.supplier.id })} aria-label={`Payment: ${row.supplier.name}`}>
                  Payment
                </Button>
              ) : null}
            </span>
          </DataCell>
        );
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Supplier balances aa rahe hain…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Supplier balances nahi khul sake" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
        {applied || type ? 'In filters par koi supplier nahi mila.' : filter === 'ALL' ? 'Abhi koi supplier nahi.' : filter === 'OWES_US' ? 'Kisi supplier se lena nahi hai.' : 'Abhi kisi supplier ka baqaya nahi.'}
      </p>
    );
  } else {
    const foot: Record<string, string> = { supplier: 'Kul', pending: pendingTotal, balance: amountText(value?.rows_balance ?? '') };
    body = (
      <DataTable
        settings={settings}
        ariaLabel="Supplier balances"
        footer={
          <DataRow data-testid="balances-total">
            {settings.visibleColumns.map(column => (
              <DataCell key={column.id} numeric={column.align === 'right'} className="tabular-nums">
                {foot[column.id] ?? ''}
              </DataCell>
            ))}
          </DataRow>
        }
      >
        {rows.map(row => (
          <DataRow key={row.supplier.id} data-testid={`balance-${row.supplier.id}`}>
            {settings.visibleColumns.map(column => cell(row, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Supplier balances"
        description="Har supplier ka aaj ka baqaya: hum ne kitna dena hai."
        actions={
          <>
            <ExportButtons
              download={() => downloadBalancesCsv(filters)}
              print={
                value
                  ? {
                      title: 'Supplier balances',
                      lines: [FILTERS.find(entry => entry.value === filter)!.label, ...(type ? [`Type: ${SUPPLIER_TYPE_LABELS[type]}`] : []), ...(applied ? [`Supplier: ${applied}`] : [])],
                      tables: [
                        {
                          columns: [{ label: 'Supplier' }, { label: 'Type' }, { label: 'Aakhri bill' }, { label: 'Aakhri payment' }, { label: 'Intezar mein' }, { label: 'Baqaya (Rs)', right: true }],
                          rows: rows.map(row => {
                            const pending = pendingOf(row);
                            return [
                              row.supplier.name,
                              SUPPLIER_TYPE_LABELS[row.supplier.type],
                              row.last_bill ? formatPlainDate(row.last_bill.date) : '–',
                              row.last_payment ? `${amountText(row.last_payment.amount)} (${lastPaymentNote(row.last_payment)})` : '–',
                              pending ? `${pending.amount} (${pending.note})` : '–',
                              amountText(row.balance),
                            ];
                          }),
                          foot: ['Kul', '', '', '', pendingTotal, amountText(value.rows_balance)],
                        },
                      ],
                    }
                  : null
              }
            />
            {mayPay ? <Button onClick={() => setPaying({})}>Nayi payment</Button> : null}
          </>
        }
      />
      {totals ? <SummaryTiles tiles={tiles(totals)} ariaLabel="Supplier balances ka khulasa" /> : null}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <FilterLabel label="Supplier">
          <SearchField ref={searchRef} label="Supplier" placeholder="Naam likhein" value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} shortcutHint="/" maxLength={100} />
        </FilterLabel>
        <Select label="Dikhayein" options={FILTERS} value={filter} onChange={event => setFilter(event.target.value as BalanceFilter)} />
        <Select label="Type" options={TYPES} value={type} onChange={event => setType(event.target.value as SupplierType | '')} />
      </form>
      <section aria-label="Supplier balances" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      <p className="text-[13.5px] text-ink-secondary">Baqaya = purana baqaya + bills − maal wapas − jo paisa diya. Jo payment intezar mein hai woh abhi baqaya se nahi kati; ulti entry OK hone tak baqaya mein rehti hai.</p>
      {paying ? (
        <SupplierPaymentDialog
          supplierId={paying.supplierId}
          onSaved={() => {
            setPaying(null);
            retry();
          }}
          onClose={() => setPaying(null)}
        />
      ) : null}
    </div>
  );
}
