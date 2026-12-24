import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Button, EmptyState, ErrorState, LoadingState } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { useDebouncedValue } from '../../../lib/paging';
import { OrderDetail } from '../order/OrderDetail';
import { fromPaisa, paisaOf } from '../money';
import { ORDER_TYPE_LABELS, type OrderType } from '../order-types';
import { PrintPortal } from '../pay/receipt/print';
import { downloadBillsCsv, getBills } from './sales-api';
import { amount, clock, count, dayMonth, spanText } from './sales-format';
import type { BillRow, BillsFilters, BillsReport } from './sales-list-types';
import { Card, Choice, Field, FIELD, FilterBar, Note, OrderTypeChoice, orderTypeOf, ReportGate, ReportHeader, Sheet, useDayRange, useReport, type SheetColumn } from './sales-parts';

/**
 * Bill wise `/pos/reports/bills` (Mahir 8.2, docs/engineering/mahir-8.2-sale-report-contract.md S-6; design
 * docs/design/mahir-8.2/Bills.dc.html): the paid bills of a range of business days, fifty a page, with the total of
 * every page. `pos.report.view`; with `pos.order.view` a bill opens the Counter's order detail, here read-only. No
 * customer name, phone or address on this page.
 */
export const BILLS_PAGE_SIZE = 50;

export function BillWisePage() {
  const { key, search } = useLocation();
  return (
    <ReportGate title="Bill wise">
      <BillWiseScreen key={key} search={search} />
    </ReportGate>
  );
}

type Option = { value: string; label: string };
const methodName = (method: { name: string; kind: string }) => (method.kind === 'CREDIT' ? 'Udhaar' : method.name);

function BillWiseScreen({ search }: { search: string }) {
  const canOpenBill = can(useCurrentUser(), 'pos.order.view');
  const asked = useMemo(() => new URLSearchParams(search), [search]);
  const [from, to] = [asked.get('from'), asked.get('to')];
  const range = useDayRange(from && to ? { from, to } : 'TODAY');
  const [orderType, setOrderType] = useState<OrderType | ''>(orderTypeOf(asked.get('order_type')));
  const [method, setMethod] = useState('');
  const [cashier, setCashier] = useState('');
  const [typed, setTyped] = useState('');
  const number = useDebouncedValue(typed.trim().replace(/^#/, ''), 300);
  const numberError = number !== '' && !/^[0-9]{1,15}$/.test(number) ? 'Bill ya order number mein sirf hindse likhein.' : undefined;
  const filters: BillsFilters | null =
    range.days && !numberError ? { ...range.days, order_type: orderType || undefined, method: method || undefined, cashier_id: cashier || undefined, number: number || undefined } : null;

  // The cursor of every page opened so far; other filters start again at the first page.
  const filterKey = JSON.stringify(filters);
  const [paging, setPaging] = useState<{ key: string; cursors: string[] }>({ key: '', cursors: [] });
  const cursors = paging.key === filterKey ? paging.cursors : [];
  const cursor = cursors.at(-1) ?? null;
  const [options, setOptions] = useState<{ methods: Option[]; cashiers: Option[] }>({ methods: [], cashiers: [] });
  const { load, retry } = useReport<BillsReport>(filters ? `${filterKey}${cursor ?? ''}` : null, async () => {
    const report = await getBills(filters!, cursor);
    setOptions(old => {
      const cashiers = report.cashier_options.map(entry => ({ value: entry.id, label: entry.name }));
      // A chosen cashier stays in the list when the new days have no shift of theirs.
      const kept = old.cashiers.filter(entry => entry.value === cashier && !cashiers.some(other => other.value === entry.value));
      return { methods: report.method_options.map(entry => ({ value: entry.id, label: methodName(entry) })), cashiers: [...cashiers, ...kept] };
    });
    return report;
  });
  const report = load.status === 'live' ? load.report : null;
  const first = cursors.length * BILLS_PAGE_SIZE + 1;
  const shown = report ? `${count(first)} se ${count(first + report.rows.length - 1)}, kul ${count(report.total.bills)}` : '';
  const about = report ? `${spanText(report.from, report.to)} · ${count(report.total.bills)} ${report.total.bills === 1 ? 'bill' : 'bills'}` : '';
  const chosen = [orderType && ORDER_TYPE_LABELS[orderType], options.methods.find(entry => entry.value === method)?.label, options.cashiers.find(entry => entry.value === cashier)?.label, number && `number ${number}`].filter(Boolean);

  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [printJob, setPrintJob] = useState<{ id: number; node: ReactNode } | null>(null);
  const print = useCallback((node: ReactNode) => setPrintJob(job => ({ id: (job?.id ?? 0) + 1, node })), []);
  const donePrinting = useCallback(() => setPrintJob(null), []);

  return (
    <div className="flex flex-col gap-4 text-[14px] text-ink" data-testid="bill-wise">
      <ReportHeader
        title="Bill wise"
        about={about || ' '}
        disabled={!report || report.total.bills === 0}
        download={() => downloadBillsCsv(filters!)}
        print={{ about: `${about}${chosen.length > 0 ? ` · ${chosen.join(' · ')}` : ''} · is kaghaz par ${shown}`, body: report ? <BillsTable report={report} /> : null }}
      />
      <FilterBar error={range.error ?? numberError}>
        {range.fields}
        <OrderTypeChoice value={orderType} onChange={setOrderType} />
        <Choice label="Paisa kaise aaya" value={method} options={[{ value: '', label: 'Sab' }, ...options.methods]} onChange={setMethod} />
        <Choice label="Cashier" value={cashier} options={[{ value: '', label: 'Sab' }, ...options.cashiers]} onChange={setCashier} />
        <Field label="Bill ya order number">
          <input type="text" inputMode="numeric" className={FIELD} placeholder="maslan 4823" value={typed} onChange={event => setTyped(event.target.value)} />
        </Field>
      </FilterBar>
      {filters === null && (range.error ?? numberError) ? null : load.status === 'loading' ? (
        <LoadingState label="Bills aa rahe hain…" rows={8} />
      ) : load.status === 'error' ? (
        <ErrorState title="Bills nahi khul sake" message={load.message} onRetry={retry} />
      ) : load.report.rows.length === 0 ? (
        <EmptyState title="Koi bill nahi" message={chosen.length > 0 ? 'Filter badal kar dekhein.' : 'In dinon mein koi bill paid nahi hua.'} />
      ) : (
        <>
          <BillsTable report={load.report} onOpen={canOpenBill ? row => setOpenOrder(row.order_id) : undefined} />
          <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-ink-secondary" data-testid="bills-shown">
              {shown}
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" className="h-11" disabled={cursors.length === 0} onClick={() => setPaging({ key: filterKey, cursors: cursors.slice(0, -1) })}>
                Pichla
              </Button>
              <Button
                variant="secondary"
                className="h-11"
                disabled={load.report.next_cursor === null}
                onClick={() => load.report.next_cursor !== null && setPaging({ key: filterKey, cursors: [...cursors, load.report.next_cursor] })}
              >
                Agla
              </Button>
            </div>
          </nav>
          <p className="text-ink-secondary" data-testid="bills-limits">
            Print mein sirf is page ke bills aate hain. CSV ek dafa mein zyada se zyada {count(BILLS_CSV_MAX)} bills deta hai; zyada hon to din ya filter kam karein.
          </p>
        </>
      )}
      {openOrder ? (
        <OrderDetail
          orderId={openOrder}
          row={undefined}
          canAddItems={false}
          canHandOver={false}
          handOverBusy={false}
          onAddItems={() => {}}
          onHandOver={() => {}}
          onClose={() => setOpenOrder(null)}
          payment={{ canPay: false, payBlocked: null, canReprint: false, onPay: () => {}, print }}
        />
      ) : null}
      {printJob ? (
        <PrintPortal key={printJob.id} onDone={donePrinting}>
          {printJob.node}
        </PrintPortal>
      ) : null}
    </div>
  );
}

/** The backend's CSV_EXPORT_MAX_ROWS; above it the download answers BILLS_EXPORT_TOO_LARGE. */
const BILLS_CSV_MAX = 5000;

/** "Cash"; a split names each part: "Cash 1,000 + Card 850". */
function paymentText(row: BillRow): string {
  if (row.payments.length === 1) return methodName(row.payments[0]!);
  return row.payments.map(part => `${methodName(part)} ${amount(part.amount)}`).join(' + ');
}

/** The one place for this table's columns. */
const billColumns = (onOpen: ((row: BillRow) => void) | undefined): SheetColumn<BillRow>[] => [
  {
    label: 'Bill',
    width: '9%',
    render: row =>
      onOpen ? (
        <button type="button" className="font-bold text-info-700 hover:underline" onClick={() => onOpen(row)} aria-label={`Bill ${row.bill_number} kholein`}>
          {row.bill_number}
        </button>
      ) : (
        row.bill_number
      ),
  },
  { label: 'Waqt', width: '14%', render: row => <span className="whitespace-nowrap">{`${dayMonth(row.paid_at)}, ${clock(row.paid_at)}`}</span> },
  // The token; an order without one (a table's) by its order number, which the search finds too.
  { label: 'Order', width: '8%', render: row => <span className="whitespace-nowrap">{row.token_no === null ? `Order ${row.order_number}` : `#${row.token_no}`}</span> },
  { label: 'Type', width: '12%', render: row => ORDER_TYPE_LABELS[row.order_type] },
  { label: 'Cashier', width: '10%', render: row => row.cashier_name },
  { label: 'Paisa kaise aaya', width: '15%', render: paymentText },
  { label: 'Items', numeric: true, render: row => amount(row.items) },
  { label: 'Discount', numeric: true, render: row => amount(row.discounts) },
  { label: 'Delivery', numeric: true, render: row => amount(row.delivery_charges) },
  { label: 'Tax', numeric: true, render: row => amount(row.tax) },
  { label: 'Total', numeric: true, render: row => <strong className="font-extrabold">{amount(row.total)}</strong> },
];

function BillsTable({ report: { rows, total }, onOpen }: { report: BillsReport; onOpen?: ((row: BillRow) => void) | undefined }) {
  // Tax inside the prices is in Items already: Items - Discount + Delivery = Total, and the Tax column is not added again.
  const over = paisaOf(total.items) - paisaOf(total.discounts) + paisaOf(total.delivery_charges) + paisaOf(total.tax) - paisaOf(total.total);
  const inside = over > 0n && over <= paisaOf(total.tax) ? fromPaisa(over) : null;
  return (
    <Card title="Bills">
      <Sheet<BillRow>
        label="Bills"
        minWidth="min-w-[1000px]"
        rows={rows}
        rowKey={row => row.id}
        columns={billColumns(onOpen)}
        total={[`Sab ${count(total.bills)} ${total.bills === 1 ? 'bill' : 'bills'}`, '', '', '', '', '', amount(total.items), amount(total.discounts), amount(total.delivery_charges), amount(total.tax), amount(total.total)]}
      />
      <Note>{onOpen ? 'Bill dabayein to poora bill khulta hai. ' : ''}Total neeche sab bills ka hai, sirf is page ka nahi.</Note>
      {inside ? <Note testId="bills-tax-note">Tax mein se Rs {amount(inside)} prices ke andar hai, Total mein dobara nahi jurta.</Note> : null}
    </Card>
  );
}
