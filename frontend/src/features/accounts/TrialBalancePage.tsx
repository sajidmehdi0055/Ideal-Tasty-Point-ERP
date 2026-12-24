import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, ErrorState, Input, LoadingState, NoAccessState, PageIntro, Select } from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { karachiToday } from '../../lib/format';
import { queryString } from '../../lib/paging';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { ExportButtons } from '../purchasing/supplier-ledger/parts';
import { downloadTrialBalanceCsv, getTrialBalance } from './api';
import { RANGE_ERROR } from './LedgerPage';
import { accountLabel, ACCOUNTS_PATHS, balanceText, describeAccountsError, figure, monthName, rangeText, wholeMonth } from './messages';
import { Block } from './parts';
import type { TrialBalanceFigures, TrialBalanceFilters } from './types';

const FIGURES: readonly (keyof TrialBalanceFigures)[] = ['opening_debit', 'opening_credit', 'movement_debit', 'movement_credit', 'closing_debit', 'closing_credit'];
const EMPTY_OPTIONS = [
  { value: 'hide', label: 'Chupayein' },
  { value: 'show', label: 'Dikhayein' },
];

/** The six money columns; the middle two carry the month's name when the dates are one whole month (picture: "January Dr"). */
function columnsFor(from: string | undefined, to: string | undefined): ColumnDef[] {
  const period = from && to && wholeMonth(from, to) ? monthName(from).split(' ')[0]! : 'Muddat';
  const money = (id: string, label: string): ColumnDef => ({ id, label, minWidth: 104, defaultWidth: 124, align: 'right' });
  return [
    { id: 'account', label: 'Khata', required: true, minWidth: 200 },
    money('opening_debit', 'Shuru Dr'),
    money('opening_credit', 'Shuru Cr'),
    money('movement_debit', `${period} Dr`),
    money('movement_credit', `${period} Cr`),
    money('closing_debit', 'Aakhir Dr'),
    money('closing_credit', 'Aakhir Cr'),
  ];
}
const figureTexts = (row: TrialBalanceFigures) => FIGURES.map(key => figure(row[key]));

/**
 * Trial balance `/accounts/trial-balance` (Mahir 10.1 contract 7; picture TrialBalance). Every figure, the totals and
 * the difference are the server's; an account's name opens its ledger for the same dates.
 */
export function TrialBalancePage() {
  if (!useCan()('accounts.ledger.view')) return <NoAccessState title="You don't have access to Trial balance" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  return <TrialBalanceView />;
}

function TrialBalanceView() {
  const [today] = useState(() => karachiToday());
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [empty, setEmpty] = useState('hide');

  const rangeError = from && to && from > to ? RANGE_ERROR : undefined;
  const typed: TrialBalanceFilters = { ...(from ? { date_from: from } : {}), ...(to ? { date_to: to } : {}), hide_empty: empty === 'hide' };
  const [valid, setValid] = useState(typed);
  if (!rangeError && JSON.stringify(valid) !== JSON.stringify(typed)) setValid(typed);
  const { state, value: report, retry } = useAnswer(JSON.stringify(valid), () => getTrialBalance(valid), describeAccountsError);
  useRefetchOnFocus(retry);

  // The widths are kept per browser; the two middle labels change with the dates, the ids do not.
  const columns = useMemo(() => columnsFor(valid.date_from, valid.date_to), [valid.date_from, valid.date_to]);
  const settings = useTableSettings('accounts-trial-balance', columns);
  const balanced = report ? figure(report.difference) === '' : true;

  function cells(first: ReactNode, texts: string[], bold = false): ReactNode {
    return settings.visibleColumns.map(column => {
      if (column.id === 'account') {
        return (
          <DataCell key={column.id} className="font-bold">
            {first}
          </DataCell>
        );
      }
      return (
        <DataCell key={column.id} numeric className={bold ? 'font-bold' : ''}>
          {texts[FIGURES.indexOf(column.id as keyof TrialBalanceFigures)]}
        </DataCell>
      );
    });
  }

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Trial balance nahi khul saka" message={state.message} onRetry={retry} />;
  else if (!report) body = <LoadingState label="Trial balance aa raha hai…" rows={8} />;
  else if (report.rows.length === 0) {
    body = (
      <p className="px-4 py-10 text-center text-[13px] text-ink-muted">
        In tareekhon tak kisi khate mein koi raqam nahi. Hisaab shuru na hua ho to pehle Owner "Saal aur mahine" mein shuru ki tareekh deta hai.
      </p>
    );
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Trial balance" footer={<DataRow data-testid="trial-total">{cells('Kul', figureTexts(report.totals), true)}</DataRow>}>
        {report.rows.map(row => (
          <DataRow key={row.account.id} data-testid={`trial-${row.account.code}`}>
            {cells(
              <Link to={`${ACCOUNTS_PATHS.ledger}${queryString({ account: row.account.id, from: valid.date_from, to: valid.date_to })}`} className="underline-offset-2 hover:underline">
                {accountLabel(row.account)}
              </Link>,
              figureTexts(row),
            )}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Trial balance"
        description={
          <span data-testid="trial-summary" className="flex flex-wrap items-center gap-2">
            <span>
              {rangeText(valid.date_from, valid.date_to)}
              {report ? ` · ${balanced ? 'dono taraf barabar' : 'dono taraf barabar nahi'}` : ''}
            </span>
            {report ? <Badge tone={balanced ? 'success' : 'danger'}>Farq {balanced ? '0' : balanceText(report.difference)}</Badge> : null}
          </span>
        }
        actions={
          <ExportButtons
            describe={describeAccountsError}
            download={() => downloadTrialBalanceCsv(valid)}
            print={
              report
                ? {
                    title: 'Trial balance',
                    lines: [`${rangeText(report.date_from, report.date_to)} · Farq ${balanced ? '0' : balanceText(report.difference)}`],
                    tables: [
                      {
                        columns: columns.map(column => ({ label: column.label, right: column.align === 'right' })),
                        rows: report.rows.map(row => [accountLabel(row.account), ...figureTexts(row)]),
                        foot: ['Kul', ...figureTexts(report.totals)],
                      },
                    ],
                  }
                : null
            }
          />
        }
      />
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:max-w-3xl">
        <Input label="Kab se" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} error={rangeError} className="bg-canvas" />
        <Input label="Kab tak" type="date" value={to} onChange={event => setTo(event.target.value)} className="bg-canvas" />
        <Select label="Khali khate" options={EMPTY_OPTIONS} value={empty} onChange={event => setEmpty(event.target.value)} />
      </form>
      <Block>{body}</Block>
    </div>
  );
}
