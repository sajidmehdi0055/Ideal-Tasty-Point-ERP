import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, ErrorState, LoadingState, LoadMore, Modal, NoAccessState, PageIntro, Select } from '../../design-system/components';
import { DataCell, DataRow, DataTable, useTableSettings, type ColumnDef } from '../../design-system/data-table';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE, ROLE_LABELS, type Role } from '../../lib/auth-types';
import { formatDateTime, plural } from '../../lib/format';
import { usePagedList } from '../../lib/paging';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { amountText, shortDay } from '../purchasing/supplier-ledger/messages';
import { ExportButtons, TwoLine } from '../purchasing/supplier-ledger/parts';
import { BillFiles } from '../stock/receiving/components/BillFiles';
import { formatPlainDate, formatRsText } from '../stock/receiving/helpers';
import { downloadEntriesCsv, getEntry, listAccounts, listEntries } from './api';
import { EntryButtons, useEntryActions, type EntryAction } from './entry-actions';
import { ENTRY_FILE_TRANSPORT, EntryForm } from './EntryForm';
import { accountLabel, ACCOUNTS_PATHS, describeAccountsError, figure, KIND_LABELS, sourceLink, STATE_CHIP, stateNote } from './messages';
import { Block, EntryStateChip, Footnote, NotSetUp } from './parts';
import { ENTRY_STATES, type EntryFilters, type EntryRow, type EntryState } from './types';

export const PAGE_SIZE = 50;

const COLUMNS: readonly ColumnDef[] = [
  { id: 'number', label: 'Number', required: true, minWidth: 112, defaultWidth: 120 },
  { id: 'date', label: 'Tareekh', required: true, minWidth: 104, defaultWidth: 120 },
  { id: 'kind', label: 'Qisam', minWidth: 100, defaultWidth: 210 },
  { id: 'narration', label: 'Tafseel', required: true, minWidth: 160 },
  { id: 'amount', label: 'Raqam', required: true, minWidth: 110, defaultWidth: 120, align: 'right' },
  { id: 'state', label: 'Halat', required: true, minWidth: 178, defaultWidth: 210 },
  { id: 'actions', label: 'Actions', required: true, hideLabel: true, minWidth: 130, defaultWidth: 220, resizable: false },
];
const STATES: { value: EntryState | ''; label: string }[] = [{ value: '', label: 'Sab' }, ...ENTRY_STATES.map(value => ({ value, label: STATE_CHIP[value].label }))];
const isState = (value: string | null): value is EntryState => (ENTRY_STATES as readonly string[]).includes(value ?? '');

/**
 * Hath se entry `/accounts/entries` (Mahir 10.1 contract 7; picture Voucher). `accounts.entry.record` writes and, alone,
 * sees only the caller's own entries; `accounts.ledger.view` sees them all, with CSV. The server's `allowed` decides the
 * buttons (OK and Radd: the Owner). `?open=<id>` opens one entry (the ledger's link), `?state=` filters the list.
 */
export function EntriesPage() {
  const can = useCan();
  if (!can('accounts.entry.record') && !can('accounts.ledger.view')) {
    return <NoAccessState title="You don't have access to Manual entries" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Entries />;
}

function Entries() {
  const can = useCan();
  const writes = can('accounts.entry.record');
  const seesAll = can('accounts.ledger.view');
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const status = isState(params.get('state')) ? (params.get('state') as EntryState) : '';
  const settings = useTableSettings('accounts-entries', COLUMNS);

  const chart = useAnswer('accounts', listAccounts, describeAccountsError);
  const filters: EntryFilters = status ? { state: status } : {};
  const { state, loadMore, retry } = usePagedList<EntryRow>(
    JSON.stringify(filters),
    cursor => listEntries(filters, cursor ? { limit: PAGE_SIZE, cursor } : { limit: PAGE_SIZE }),
    describeAccountsError,
  );
  useRefetchOnFocus(retry);
  const [detailVersion, setDetailVersion] = useState(0);
  // After every action the list and the open entry are read again.
  const { act, busy, overlay } = useEntryActions(() => {
    retry();
    setDetailVersion(value => value + 1);
  });

  function setParam(name: 'open' | 'state', value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  }

  const rows = state.status === 'live' ? state.rows : [];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;

  function cell(row: EntryRow, id: string): ReactNode {
    switch (id) {
      case 'number': {
        const source = sourceLink(row, can);
        return (
          <DataCell key={id} className="font-bold">
            {source ? (
              // Mahir 10.3 and 10.4b: an automatic entry opens its day report, bill, payment …; its lines are under "Lines dekhein".
              <Link to={source.to} aria-label={`${row.number}: ${source.label}`} className="rounded-control underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
                {row.number}
              </Link>
            ) : (
              <button type="button" onClick={() => setParam('open', row.id)} className="rounded-control underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
                {row.number}
              </button>
            )}
          </DataCell>
        );
      }
      case 'date':
        return <DataCell key={id}>{shortDay(row.entry_date)}</DataCell>;
      case 'kind':
        return (
          <DataCell key={id} title={KIND_LABELS[row.kind]}>
            {KIND_LABELS[row.kind]}
          </DataCell>
        );
      case 'narration': {
        const sub = [row.reference, seesAll ? row.created_by_name : null].filter(Boolean).join(' · ');
        return (
          <DataCell key={id} title={row.narration}>
            <TwoLine main={row.narration} sub={sub || null} />
          </DataCell>
        );
      }
      case 'amount':
        return (
          <DataCell key={id} numeric>
            {amountText(row.amount)}
          </DataCell>
        );
      case 'state': {
        const note = stateNote(row);
        return (
          <DataCell key={id} title={note ?? undefined}>
            <TwoLine main={<EntryStateChip state={row.state} />} sub={note} />
          </DataCell>
        );
      }
      default:
        return (
          <DataCell key={id} wrap>
            {row.kind === 'AUTO' ? (
              <Button size="sm" variant="secondary" className="my-1" aria-label={`Lines dekhein: ${row.number}`} onClick={() => setParam('open', row.id)}>
                Lines dekhein
              </Button>
            ) : (
              <EntryButtons row={row} onAction={act} busy={busy} />
            )}
          </DataCell>
        );
    }
  }

  let body: ReactNode;
  if (state.status === 'loading') body = <LoadingState label="Entries aa rahi hain…" rows={5} />;
  else if (state.status === 'error') body = <ErrorState title="Entries nahi khul sakin" message={state.message} onRetry={retry} />;
  else if (rows.length === 0) {
    body = <p className="px-4 py-10 text-center text-[13px] text-ink-muted">{status ? 'Is halat ki koi entry nahi.' : seesAll ? 'Abhi koi entry nahi.' : 'Aap ne abhi koi entry nahi likhi.'}</p>;
  } else {
    body = (
      <DataTable settings={settings} ariaLabel="Pichli entries">
        {rows.map(row => (
          <DataRow key={row.id} data-testid={`entry-${row.number}`}>
            {settings.visibleColumns.map(column => cell(row, column.id))}
          </DataRow>
        ))}
      </DataTable>
    );
  }

  let form: ReactNode = null;
  if (writes) {
    if (chart.state.status === 'error') form = <ErrorState title="Chart of accounts nahi khul saki" message={chart.state.message} onRetry={chart.retry} />;
    else if (!chart.value) form = <LoadingState label="Form aa raha hai…" rows={3} />;
    else if (chart.value.length === 0) form = <Block><NotSetUp /></Block>;
    else form = <EntryForm accounts={chart.value} onSaved={retry} />;
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Manual entries"
        description="Supplier ki payment yahan nahi, Supplier payments mein likhi jati hai."
        actions={
          seesAll ? (
            <ExportButtons
              describe={describeAccountsError}
              download={() => downloadEntriesCsv(filters)}
              print={
                state.status === 'live'
                  ? {
                      title: 'Manual entries',
                      lines: [`Halat: ${STATES.find(entry => entry.value === status)!.label}`, ...(more ? [`Sirf pehli ${rows.length} entries. Poori list CSV mein hai.`] : [])],
                      tables: [
                        {
                          columns: [{ label: 'Number' }, { label: 'Tareekh' }, { label: 'Qisam' }, { label: 'Tafseel' }, { label: 'Raqam', right: true }, { label: 'Kis ne likha' }, { label: 'Halat' }],
                          rows: rows.map(row => {
                            const note = stateNote(row);
                            return [
                              row.number,
                              formatPlainDate(row.entry_date),
                              KIND_LABELS[row.kind],
                              row.narration,
                              amountText(row.amount),
                              row.created_by_name ?? '',
                              note ? `${STATE_CHIP[row.state].label} (${note})` : STATE_CHIP[row.state].label,
                            ];
                          }),
                        },
                      ],
                    }
                  : null
              }
            />
          ) : null
        }
      />
      {form}
      <Block
        heading={seesAll ? 'Pichli entries' : 'Aap ki likhi hui entries'}
        id="accounts-entries"
        actions={
          <div className="w-56">
            <Select label="Halat" options={STATES} value={status} onChange={event => setParam('state', event.target.value || null)} />
          </div>
        }
      >
        {body}
        {more && rows.length > 0 ? <LoadMore noun="entries" state={more} onLoadMore={loadMore} /> : null}
      </Block>
      <Footnote>
        Accountant ya Manager likhe to Owner ki OK ke baad hisaab mein lagti hai; Owner khud likhe to seedha. Lagi hui entry delete nahi hoti: ulti entry (reversal) banti hai, wajah ke saath. Journal mein do ya
        zyada khate khud chunte hain, dono taraf ka total barabar ho to hi save hota hai.
      </Footnote>
      {rows.length > 0 ? (
        <p aria-live="polite" className="text-[13.5px] text-ink-secondary">
          {more ? `Pehli ${rows.length} entries dikh rahi hain, aur bhi hain.` : `${plural(rows.length, 'entry', 'entries')} dikh rahi ${rows.length === 1 ? 'hai' : 'hain'}.`}
        </p>
      ) : null}

      {openId ? <EntryDetailDialog key={openId} id={openId} version={detailVersion} onAction={act} busy={busy} onOpen={id => setParam('open', id)} onClose={() => setParam('open', null)} /> : null}
      {overlay}
    </div>
  );
}

/** One entry read fresh: its lines, who wrote and decided it, its photos, and the same buttons as its row. */
function EntryDetailDialog({
  id,
  version,
  onAction,
  busy,
  onOpen,
  onClose,
}: {
  id: string;
  /** Goes up after an action: the entry is read again. */
  version: number;
  onAction: (action: EntryAction, row: EntryRow) => void;
  busy: string | null;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const can = useCan();
  const { state, value: entry, retry } = useAnswer(`${id}#${version}`, () => getEntry(id), describeAccountsError);

  const link = (target: { id: string; number: string }) => (
    <button type="button" onClick={() => onOpen(target.id)} className="font-semibold underline underline-offset-2">
      {target.number}
    </button>
  );
  const source = entry ? sourceLink(entry, can) : null;
  const facts: [string, ReactNode][] = entry
    ? [
        ['Qisam', KIND_LABELS[entry.kind]],
        ['Tafseel', entry.narration],
        ...(entry.reference ? ([['Reference', entry.reference]] as [string, ReactNode][]) : []),
        ['Raqam', <b key="amount">{formatRsText(entry.amount)}</b>],
        ['Halat', <EntryStateChip key="state" state={entry.state} />],
        [
          'Kis ne likha',
          entry.created_by_name ? `${entry.created_by_name} (${ROLE_LABELS[entry.created_role as Role] ?? entry.created_role ?? ''}) · ${formatDateTime(entry.created_at)}` : `Software · ${formatDateTime(entry.created_at)}`,
        ],
        ...(source
          ? ([
              [
                'Kis se bani',
                <Link key="source" to={source.to} className="font-semibold underline underline-offset-2">
                  {entry.source_ref && entry.source_ref.kind !== 'POS_DAY' ? `${source.label} kholein` : `${formatPlainDate(entry.entry_date)} ki day report kholein`}
                </Link>,
              ],
            ] as [string, ReactNode][])
          : []),
        ...(entry.reverses ? ([['Kis ki ulti', link(entry.reverses)]] as [string, ReactNode][]) : []),
        ...(entry.reversal ? ([['Ulti entry', link(entry.reversal)]] as [string, ReactNode][]) : []),
      ]
    : [];
  const steps = entry
    ? [
        entry.decision
          ? `${entry.decision.outcome === 'APPROVED' ? 'OK' : 'Radd'}: ${entry.decision.by ?? 'Owner'} · ${formatDateTime(entry.decision.at)}${entry.decision.reason ? ` · ${entry.decision.reason}` : ''}`
          : null,
        entry.posted_at ? `Hisaab mein lagi: ${formatDateTime(entry.posted_at)}` : null,
      ].filter(step => step !== null)
    : [];

  return (
    <Modal
      open
      size="medium"
      title={entry ? `${entry.number} · ${formatPlainDate(entry.entry_date)}` : 'Entry'}
      onClose={onClose}
      footer={
        <>
          {entry && (entry.allowed.decide || entry.allowed.reverse) ? <EntryButtons row={entry} onAction={onAction} busy={busy} /> : null}
          <Button variant="secondary" size="sm" className="my-1" onClick={onClose}>
            Wapas
          </Button>
        </>
      }
    >
      {state.status === 'loading' ? <LoadingState label="Entry aa rahi hai…" rows={4} /> : null}
      {state.status === 'error' ? <ErrorState title="Entry nahi khul saki" message={state.message} onRetry={retry} /> : null}
      {entry ? (
        <div className="flex flex-col gap-4 text-[13px]">
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-ink-muted">{label}</dt>
                <dd className="break-words text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <table aria-label="Entry ki lines" className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs font-semibold text-ink-muted">
                <th scope="col" className="py-1.5 pr-2">Khata</th>
                <th scope="col" className="py-1.5 pr-2 text-right">Dr</th>
                <th scope="col" className="py-1.5 text-right">Cr</th>
              </tr>
            </thead>
            <tbody>
              {entry.lines.map(line => (
                <tr key={line.line_no} className="border-b border-line last:border-b-0">
                  <th scope="row" className="py-1.5 pr-2 text-left font-semibold text-ink">
                    {can('accounts.ledger.view') ? (
                      <Link to={`${ACCOUNTS_PATHS.ledger}?account=${encodeURIComponent(line.account.id)}`} className="underline underline-offset-2">
                        {accountLabel(line.account)}
                      </Link>
                    ) : (
                      accountLabel(line.account)
                    )}
                    {line.remark ? <span className="block text-xs font-medium text-ink-muted">{line.remark}</span> : null}
                  </th>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{figure(line.debit)}</td>
                  <td className="py-1.5 text-right tabular-nums">{figure(line.credit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {steps.length > 0 ? (
            <ol aria-label="Ab tak kya hua" className="flex flex-col gap-1.5 rounded-control bg-canvas-sunken px-3.5 py-3 text-ink-secondary">
              {steps.map(step => (
                <li key={step} className="break-words">
                  {step}
                </li>
              ))}
            </ol>
          ) : null}
          <BillFiles
            billId={entry.id}
            label={entry.number}
            files={entry.files.map(file => ({ ...file, uploaded_by_name: file.uploaded_by_name ?? '—' }))}
            canAdd={entry.allowed.add_file}
            onAdded={retry}
            transport={ENTRY_FILE_TRANSPORT}
          />
        </div>
      ) : null}
    </Modal>
  );
}
