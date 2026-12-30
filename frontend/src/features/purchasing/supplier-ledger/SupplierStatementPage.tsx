import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select } from '../../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../../design-system/data-table';
import { useCan } from '../../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { useItemLookup } from '../../stock/item-lookup';
import { formatPlainDate } from '../../stock/receiving/helpers';
import { usePackLookup } from '../../stock/receiving/pack-lookup';
import { ReceiptDetailDialog } from '../../stock/receiving/ReceiptDetailDialog';
import { openAmount, openText } from '../payment-parts/part-texts';
import { downloadStatementCsv, getOpening, getStatement } from './api';
import { useAnswer, useRefetchOnFocus } from './hooks';
import { amountText, balanceWords, lineDetails, lineLabel, OPENING_AFTER_FIRST, shortDay, splitPending, STATE_CHIP } from './messages';
import { OpeningBalanceDialog } from './OpeningBalanceDialog';
import { ErrorBox, ExportButtons, StateChip } from './parts';
import { SupplierPaymentDialog } from './SupplierPaymentDialog';
import { SUPPLIER_PAYMENTS_PATH } from './SupplierPaymentsPage';
import type { PaymentRow, StatementAnswer, StatementFilters, StatementKindFilter, StatementLine } from './types';

const LINE_COLUMNS: readonly ColumnDef[] = [
  { id: 'date', label: 'Tareekh', required: true, minWidth: 80, defaultWidth: 100 },
  { id: 'kind', label: 'Kya hua', required: true, minWidth: 140, defaultWidth: 170 },
  { id: 'number', label: 'Number', minWidth: 114, defaultWidth: 130 },
  { id: 'details', label: 'Tafseel', minWidth: 160 },
  { id: 'up', label: 'Barha (Rs)', minWidth: 100, defaultWidth: 120, align: 'right' },
  { id: 'down', label: 'Kam hua (Rs)', minWidth: 110, defaultWidth: 130, align: 'right' },
  { id: 'balance', label: 'Baqaya (Rs)', required: true, minWidth: 110, defaultWidth: 130, align: 'right' },
];
const PENDING_COLUMNS: readonly ColumnDef[] = [
  { id: 'date', label: 'Tareekh', required: true, minWidth: 80, defaultWidth: 110 },
  { id: 'number', label: 'Number', required: true, minWidth: 114, defaultWidth: 140 },
  { id: 'method', label: 'Tareeqa', minWidth: 160 },
  { id: 'state', label: 'Halat', required: true, minWidth: 190, defaultWidth: 280 },
  { id: 'amount', label: 'Rs', required: true, minWidth: 110, defaultWidth: 200, align: 'right' },
];
const KINDS: { value: StatementKindFilter | ''; label: string }[] = [
  { value: '', label: 'Sab lines' },
  { value: 'BILL', label: 'Sirf bills' },
  { value: 'PAYMENT', label: 'Sirf payments' },
  { value: 'RETURN', label: 'Sirf wapsi' },
];

const printColumns = (columns: readonly ColumnDef[]) => columns.map(column => ({ label: column.label, right: column.align === 'right' }));
const lineTexts = (line: StatementLine) => [
  shortDay(line.date),
  lineLabel(line),
  line.number ?? '–',
  lineDetails(line),
  line.up === null ? '' : amountText(line.up),
  line.down === null ? '' : amountText(line.down),
  amountText(line.balance),
];
const broughtForwardTexts = ({ date, balance }: NonNullable<StatementAnswer['brought_forward']>) => [
  shortDay(date),
  'Pichla baqaya',
  '–',
  `${shortDay(date)} se pehle ka hisab`,
  '',
  '',
  amountText(balance),
];
const totalTexts = (statement: StatementAnswer) => ['Kul', '', '', '', amountText(statement.totals.up), amountText(statement.totals.down), amountText(statement.closing_balance)];
const pendingTexts = (row: PaymentRow) => [shortDay(row.date), row.number, openText(row), STATE_CHIP[row.state].label, amountText(openAmount(row))];

const PENDING_HEADING = 'Abhi baqaya mein shamil nahi';
const REVERSALS_HEADING = 'Ulti entry ka intezar (abhi baqaya mein shamil hai)';

/** Waiting payments and cheques, or waiting reversals, under their own heading. */
function WaitingTable({ id, heading, rows, settings, linkable }: { id: string; heading: string; rows: PaymentRow[]; settings: ReturnType<typeof useTableSettings>; linkable: boolean }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-bold text-ink">
        {heading}
      </h2>
      <div className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        <DataTable settings={settings} ariaLabel={heading}>
          {rows.map(row => {
            const [date, number, method, , amount] = pendingTexts(row);
            return (
              <DataRow key={`${row.source}:${row.id}`}>
                <DataCell className="font-bold">{date}</DataCell>
                <DataCell>
                  {row.source === 'PAYMENT' && linkable ? (
                    <Link to={`${SUPPLIER_PAYMENTS_PATH}?open=${encodeURIComponent(row.id)}`} className="underline underline-offset-2">
                      {number}
                    </Link>
                  ) : (
                    number
                  )}
                </DataCell>
                <DataCell title={method}>{method}</DataCell>
                <DataCell>
                  <StateChip state={row.state} />
                </DataCell>
                <DataCell numeric>{amount}</DataCell>
              </DataRow>
            );
          })}
        </DataTable>
      </div>
    </section>
  );
}

/** "Dono lag jayein to baqaya Rs 51,600 reh jayega." (the figure is the server's `balance_if_all_count`). */
export function ifAllCountText(pending: number, balance: string): string {
  const who = pending === 1 ? 'Yeh lag jaye' : pending === 2 ? 'Dono lag jayein' : 'Yeh sab lag jayein';
  const { theyOwe, amount } = balanceWords(balance);
  return theyOwe ? `${who} to supplier se ${amount} lena hoga.` : `${who} to baqaya ${amount} reh jayega.`;
}

/** One supplier's statement `/supplier-balances/:supplierId` (Mahir 4.4 contract 7; picture Statement). */
export function SupplierStatementPage() {
  const can = useCan();
  const { supplierId = '' } = useParams();
  if (!can('supplier.balance.view')) return <NoAccessState title="You don't have access to Supplier balances" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  return <Statement key={supplierId} supplierId={supplierId} />;
}

function Statement({ supplierId }: { supplierId: string }) {
  const can = useCan();
  const [today] = useState(() => karachiToday());
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [kind, setKind] = useState<StatementKindFilter | ''>('');
  const [dialog, setDialog] = useState<'payment' | 'opening' | StatementLine | null>(null);
  const lineSettings = useTableSettings('supplier-statement', LINE_COLUMNS);
  const pendingSettings = useTableSettings('supplier-statement-pending', PENDING_COLUMNS);
  const items = useItemLookup();
  const [packsWanted, setPacksWanted] = useState(false);
  const packs = usePackLookup(can('pack_variant.view') && packsWanted);

  const rangeError = from && to && from > to ? '"Kab se" ki tareekh "Kab tak" se pehle honi chahiye.' : undefined;
  // A wrong range asks the server nothing new: the last right one stays on screen.
  const typed: StatementFilters = { ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}), ...(kind ? { kind } : {}) };
  const [valid, setValid] = useState(typed);
  if (!rangeError && JSON.stringify(valid) !== JSON.stringify(typed)) setValid(typed);
  const { state, value: statement, retry } = useAnswer(JSON.stringify(valid), () => getStatement(supplierId, valid));
  useRefetchOnFocus(retry);

  // The head keeps the supplier while other dates load.
  const [supplier, setSupplier] = useState<StatementAnswer['supplier'] | null>(null);
  if (statement && statement.supplier !== supplier) setSupplier(statement.supplier);

  // `after_first_entry` comes with the opening balance (GET .../opening), read once there is one.
  const [afterFirstEntry, setAfterFirstEntry] = useState(false);
  const openingVersion = statement?.opening?.version_no ?? null;
  useEffect(() => {
    if (openingVersion === null) return;
    let ignore = false;
    getOpening(supplierId).then(
      opening => {
        if (!ignore) setAfterFirstEntry(opening.after_first_entry === true);
      },
      () => undefined,
    );
    return () => {
      ignore = true;
    };
  }, [supplierId, openingVersion]);

  function changed() {
    setDialog(null);
    retry();
  }

  function cells(texts: string[], line?: StatementLine): ReactNode {
    return lineSettings.visibleColumns.map(column => {
      const text = texts[LINE_COLUMNS.findIndex(entry => entry.id === column.id)];
      const opens = column.id === 'number' && line?.receipt_id && can('receipt.view');
      return (
        <DataCell key={column.id} numeric={column.align === 'right'} wrap={column.id === 'details'} className={column.id === 'balance' || column.id === 'date' ? 'font-bold' : ''}>
          {opens ? (
            <button
              type="button"
              onClick={() => setDialog(line)}
              className="rounded-control underline underline-offset-2 hover:text-ink-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              {text}
            </button>
          ) : (
            text
          )}
        </DataCell>
      );
    });
  }

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Statement nahi khul saki" message={state.message} onRetry={retry} />;
  else if (!statement) body = <LoadingState label="Statement aa rahi hai…" rows={6} />;
  else {
    body = (
      <DataTable settings={lineSettings} ariaLabel="Statement" footer={<DataRow data-testid="statement-total">{cells(totalTexts(statement))}</DataRow>}>
        {statement.brought_forward ? <DataRow data-testid="brought-forward">{cells(broughtForwardTexts(statement.brought_forward))}</DataRow> : null}
        {statement.lines.map((line, index) => (
          <DataRow key={index} data-testid="statement-line">
            {cells(lineTexts(line), line)}
          </DataRow>
        ))}
        {statement.lines.length === 0 ? (
          <tr>
            <td colSpan={lineSettings.visibleColumns.length} className="px-4 py-8 text-center text-[13px] text-ink-muted">
              In tareekhon mein koi line nahi.
            </td>
          </tr>
        ) : null}
      </DataTable>
    );
  }

  const split = statement ? splitPending(statement) : null;
  const openingWarning = statement?.opening?.after_first_entry === true || afterFirstEntry;
  const waitingCount = split ? split.pending.length + split.reversals.length : 0;
  const rangeText = `${valid.date_from ? formatPlainDate(valid.date_from) : 'Shuru'} se ${valid.date_to ? formatPlainDate(valid.date_to) : 'aaj'} tak · ${KINDS.find(entry => entry.value === (valid.kind ?? ''))!.label}`;
  const noBills = 'Payment kisi khaas bill se nahi jurti, sirf kul baqaya kam hota hai.';

  return (
    <div className="flex flex-col gap-5">
      <Link to="/supplier-balances" className="w-fit text-[13px] font-semibold text-ink-secondary underline-offset-2 hover:underline">
        ← Supplier balances
      </Link>
      <PageIntro
        title={supplier ? `${supplier.name}: statement` : 'Statement'}
        description="Tareekh ke hisab se har bill, wapsi aur payment, aur har line ke baad ka baqaya."
        actions={
          <>
            <ExportButtons
              download={() => downloadStatementCsv(supplierId, valid)}
              print={
                statement
                  ? {
                      title: `${statement.supplier.name}: statement`,
                      lines: [rangeText],
                      tables: [
                        {
                          columns: printColumns(LINE_COLUMNS),
                          rows: [...(statement.brought_forward ? [broughtForwardTexts(statement.brought_forward)] : []), ...statement.lines.map(lineTexts)],
                          foot: totalTexts(statement),
                        },
                        ...(split && split.pending.length > 0 ? [{ heading: PENDING_HEADING, columns: printColumns(PENDING_COLUMNS), rows: split.pending.map(pendingTexts) }] : []),
                        ...(split && split.reversals.length > 0 ? [{ heading: REVERSALS_HEADING, columns: printColumns(PENDING_COLUMNS), rows: split.reversals.map(pendingTexts) }] : []),
                      ],
                    }
                  : null
              }
            />
            {supplier && can('supplier.opening.manage') ? (
              <Button variant="secondary" onClick={() => setDialog('opening')}>
                Purana baqaya
              </Button>
            ) : null}
            {can('supplier.payment.record') ? (
              <Button onClick={() => setDialog('payment')} disabled={!supplier?.active} title={supplier && !supplier.active ? 'Yeh supplier band hai' : undefined}>
                Nayi payment
              </Button>
            ) : null}
          </>
        }
      />
      {openingWarning ? <ErrorBox>{OPENING_AFTER_FIRST}</ErrorBox> : null}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Input label="Kab se" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} error={rangeError} className="bg-canvas" />
        <Input label="Kab tak" type="date" value={to} onChange={event => setTo(event.target.value)} className="bg-canvas" />
        <Select label="Dikhayein" options={KINDS} value={kind} onChange={event => setKind(event.target.value as StatementKindFilter | '')} />
      </form>
      <section aria-label="Statement" className="overflow-hidden rounded-card border border-line bg-canvas shadow-card">
        {body}
      </section>
      {split && split.pending.length > 0 ? (
        <WaitingTable id="statement-pending" heading={PENDING_HEADING} rows={split.pending} settings={pendingSettings} linkable={can('supplier.payment.view') || can('supplier.payment.record')} />
      ) : null}
      {split && split.reversals.length > 0 ? (
        <WaitingTable id="statement-reversals" heading={REVERSALS_HEADING} rows={split.reversals} settings={pendingSettings} linkable={can('supplier.payment.view') || can('supplier.payment.record')} />
      ) : null}
      {statement ? (
        <p className="text-[13.5px] text-ink-secondary">
          {waitingCount > 0 ? `${ifAllCountText(waitingCount, statement.balance_if_all_count)} ` : ''}
          {noBills}
        </p>
      ) : null}

      {dialog === 'payment' ? <SupplierPaymentDialog supplierId={supplierId} onSaved={changed} onClose={() => setDialog(null)} /> : null}
      {dialog === 'opening' && supplier ? <OpeningBalanceDialog supplier={supplier} onSaved={changed} onClose={() => setDialog(null)} /> : null}
      {dialog && typeof dialog === 'object' && dialog.receipt_id && supplier ? (
        <ReceiptDetailDialog
          summary={{ id: dialog.receipt_id, receipt_date: dialog.kind === 'BILL' || dialog.kind === 'PAID_AT_RECEIVING' ? dialog.date : '', supplier_name: supplier.name, po_number: null }}
          locationLabel="—"
          items={items}
          packs={packs}
          onUnlabelled={() => setPacksWanted(true)}
          onReturned={retry}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
