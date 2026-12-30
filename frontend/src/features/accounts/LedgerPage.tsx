import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select } from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { karachiToday } from '../../lib/format';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { shortDay } from '../purchasing/supplier-ledger/messages';
import { ExportButtons } from '../purchasing/supplier-ledger/parts';
import { downloadLedgerCsv, getLedger, listAccounts } from './api';
import { accountLabel, ACCOUNTS_PATHS, balanceText, describeAccountsError, figure, rangeText } from './messages';
import { Block, NotSetUp } from './parts';
import type { Ledger, LedgerFilters, LedgerLine } from './types';

const COLUMNS: readonly ColumnDef[] = [
  { id: 'date', label: 'Tareekh', required: true, minWidth: 104, defaultWidth: 120 },
  { id: 'details', label: 'Tafseel', required: true, minWidth: 180 },
  { id: 'number', label: 'Number', minWidth: 112, defaultWidth: 130 },
  { id: 'in', label: 'Aaya', minWidth: 100, defaultWidth: 130, align: 'right' },
  { id: 'out', label: 'Gaya', minWidth: 100, defaultWidth: 130, align: 'right' },
  { id: 'balance', label: 'Baqaya', required: true, minWidth: 110, defaultWidth: 140, align: 'right' },
];
export const RANGE_ERROR = '"Kab se" ki tareekh "Kab tak" se pehle honi chahiye.';

const details = (line: LedgerLine) => (line.remark ? `${line.narration} · ${line.remark}` : line.narration);
const lineTexts = (line: LedgerLine) => [shortDay(line.date), details(line), line.number, figure(line.debit), figure(line.credit), balanceText(line.balance)];
const openingTexts = (ledger: Ledger) => [ledger.date_from ? shortDay(ledger.date_from) : '', 'Shuru ka baqaya', '', '', '', balanceText(ledger.opening_balance)];
const totalTexts = (ledger: Ledger) => ['Kul', '', '', figure(ledger.totals.debit), figure(ledger.totals.credit), balanceText(ledger.closing_balance)];

/**
 * Khata `/accounts/ledger` (Mahir 10.1 contract 7; picture Ledger, without the Naam filter of 10.3): every line of one
 * account with the balance after it. Aaya is the debit side, Gaya the credit side; every figure is the server's.
 * `?account=<id>&from=&to=` opens one account (the links of the trial balance and of an entry).
 */
export function LedgerPage() {
  if (!useCan()('accounts.ledger.view')) return <NoAccessState title="You don't have access to Ledger" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  return <LedgerView />;
}

function LedgerView() {
  const [params, setParams] = useSearchParams();
  const [today] = useState(() => karachiToday());
  const [from, setFrom] = useState(params.get('from') ?? `${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(params.get('to') ?? today);
  const settings = useTableSettings('accounts-ledger', COLUMNS);
  const chart = useAnswer('accounts', listAccounts, describeAccountsError);
  const accounts = chart.value ?? [];
  // The account of the link, else the first of the chart.
  const accountId = params.get('account') ?? accounts[0]?.id ?? '';

  const rangeError = from && to && from > to ? RANGE_ERROR : undefined;
  // A wrong range asks the server nothing new: the last right one stays on screen.
  const typed: LedgerFilters = { account_id: accountId, ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}) };
  const [valid, setValid] = useState(typed);
  if (!rangeError && JSON.stringify(valid) !== JSON.stringify(typed)) setValid(typed);
  const wanted = valid.account_id !== '';
  const { state, value: ledger, retry } = useAnswer(JSON.stringify(valid), () => (wanted ? getLedger(valid) : Promise.resolve(null)), describeAccountsError);
  useRefetchOnFocus(retry);

  function cells(texts: string[], line?: LedgerLine): ReactNode {
    return settings.visibleColumns.map(column => {
      const text = texts[COLUMNS.findIndex(entry => entry.id === column.id)];
      // A long narration without a space breaks inside its own column (QA 10.1), as the import page's messages do.
      const fit = column.id === 'details' ? '[overflow-wrap:anywhere]' : '';
      return (
        <DataCell key={column.id} numeric={column.align === 'right'} wrap={column.id === 'details'} className={column.id === 'balance' || column.id === 'date' ? 'font-bold' : fit}>
          {column.id === 'number' && line ? (
            <Link to={`${ACCOUNTS_PATHS.entries}?open=${encodeURIComponent(line.entry_id)}`} className="underline underline-offset-2">
              {text}
            </Link>
          ) : (
            text
          )}
        </DataCell>
      );
    });
  }

  let body: ReactNode;
  if (chart.state.status === 'error') body = <ErrorState title="Chart of accounts nahi khul saki" message={chart.state.message} onRetry={chart.retry} />;
  else if (!chart.value) body = <LoadingState label="Ledger aa raha hai…" rows={6} />;
  else if (accounts.length === 0) body = <NotSetUp />;
  else if (state.status === 'error') body = <ErrorState title="Ledger nahi khul saka" message={state.message} onRetry={retry} />;
  else if (!ledger) body = <LoadingState label="Ledger aa raha hai…" rows={6} />;
  else {
    body = (
      <DataTable settings={settings} ariaLabel="Ledger" footer={<DataRow data-testid="ledger-total">{cells(totalTexts(ledger))}</DataRow>}>
        <DataRow data-testid="ledger-opening">{cells(openingTexts(ledger))}</DataRow>
        {ledger.lines.map((line, index) => (
          <DataRow key={index} data-testid="ledger-line">
            {cells(lineTexts(line), line)}
          </DataRow>
        ))}
        {ledger.lines.length === 0 ? (
          <tr>
            <td colSpan={settings.visibleColumns.length} className="px-4 py-8 text-center text-[13px] text-ink-muted">
              In tareekhon mein is khate ki koi line nahi.
            </td>
          </tr>
        ) : null}
      </DataTable>
    );
  }

  const shown = ledger?.account ?? accounts.find(account => account.id === accountId) ?? null;
  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title={shown ? `Ledger: ${shown.name}` : 'Ledger'}
        description="Kisi bhi ek khate ki har line, har line ke baad baqaya."
        actions={
          accounts.length > 0 ? (
            <ExportButtons
              describe={describeAccountsError}
              download={() => downloadLedgerCsv(valid)}
              print={
                ledger
                  ? {
                      title: `Ledger: ${accountLabel(ledger.account)}`,
                      lines: [rangeText(ledger.date_from, ledger.date_to)],
                      tables: [{ columns: COLUMNS.map(column => ({ label: column.label, right: column.align === 'right' })), rows: [openingTexts(ledger), ...ledger.lines.map(lineTexts)], foot: totalTexts(ledger) }],
                    }
                  : null
              }
            />
          ) : null
        }
      />
      {accounts.length > 0 ? (
        <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:max-w-3xl">
          <Select
            label="Khata"
            options={accounts.map(account => ({ value: account.id, label: account.active ? accountLabel(account) : `${accountLabel(account)} (band)` }))}
            value={accountId}
            onChange={event => {
              const next = new URLSearchParams(params);
              next.set('account', event.target.value);
              setParams(next, { replace: true });
            }}
          />
          <Input label="Kab se" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} error={rangeError} className="bg-canvas" />
          <Input label="Kab tak" type="date" value={to} onChange={event => setTo(event.target.value)} className="bg-canvas" />
        </form>
      ) : null}
      <Block>{body}</Block>
    </div>
  );
}
