import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, ErrorBox, ErrorState, Input, LoadingState, Modal, Select, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ChevronDownIcon, ChevronRightIcon, InfoIcon, TriangleAlertIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { formatDateTime, formatQuantity } from '../../lib/format';
import { LeaveDialog, useLeaveGuard } from '../../lib/leave-guard';
import { fromPaisa } from '../../lib/money';
import { useKeyedLoad } from '../../lib/use-keyed-load';
import { useMediaQuery } from '../../lib/use-media-query';
import { useProgressiveRows } from '../../lib/use-progressive-rows';
import { useRequestKeys } from '../../lib/use-request-keys';
import { getOpeningBalances, getOpeningPreview, saveOpeningBalances } from './api';
import { accountLabel, ACCOUNTS_PATHS, balanceText, describeAccountsError, figure, isStale, longDate } from './messages';
import {
  amountProblem, blockerText, changedAccounts, droppedRows, formRows, openingLines, openingTotals, REASON_MAX, sourceText, stockListKey, typedFromSaved, typedSides, typedUnder,
  type OpeningFormRow, type TypedAmounts,
} from './opening';
import { Block } from './parts';
import type { OpeningEntry, OpeningFigures, OpeningPart, OpeningPreview, OpeningTypedAccount, UnvaluedStock } from './types';

const HEADING_ID = 'accounts-opening';
const CAPITAL_NAME = 'Owner ka lagaya hua paisa';
const NOTHING_TYPED: TypedAmounts = {};
const paisaText = (paisa: bigint) => balanceText(fromPaisa(paisa));

/** Refusals that say the page's figures or accounts are out of date: they are read again, what was typed stays. */
const READ_AGAIN: readonly string[] = [
  'OPENING_MONEY_MISSING', 'OPENING_ACCOUNT_NOT_TYPED', 'ACCOUNT_NOT_FOUND', 'OPENING_CUT_OFF_INVALID', 'OPENING_CUT_OFF_FIXED', 'OPENING_DAY_NOT_CLOSED', 'OPENING_TOO_EARLY',
  'ENTRIES_BEFORE_START', 'MONTH_LOCKED', 'NO_YEAR',
];

/** On this page NO_YEAR means that no month is open (contract 13). */
const describe = (error: unknown) =>
  error instanceof ApiError && error.code === 'NO_YEAR'
    ? 'Koi mahina khula nahi, is liye purane baqaye ka din tay nahi hota. Pehle koi mahina kholein ya agla saal banayein.'
    : describeAccountsError(error);

/** Who sees the block at all (contract 9, 10): the reader of the ledger the saved one, the Owner also the form. */
export function useSeesOpening(): boolean {
  const can = useCan();
  return can('accounts.ledger.view') || can('accounts.period.reopen');
}

interface OpeningBalancesProps {
  /** Goes up when a month was locked or reopened: the start day may be another one. */
  version: number;
  /** After a save the months before the books begin can no longer be reopened. */
  onSaved: () => void;
}

/**
 * "Purane baqaye" on Saal aur mahine (Mahir 10.2 contract 10; picture Year). Until the save the Owner sees the
 * software's figures as of one moment and types the rest; the Owner's capital is the difference. After it everybody
 * who reads the ledger sees the saved block, and the Owner has "Durust karein". What was typed lives here, above every
 * reading, so a changed figure or a failed reading never loses it.
 */
export function OpeningBalances({ version, onSaved }: OpeningBalancesProps) {
  const edits = useCan()('accounts.period.reopen');
  const toast = useToast();
  const keyFor = useRequestKeys();
  const [reads, setReads] = useState(0);
  const { load: saved, retry: retrySaved } = useKeyedLoad(`${version}:${reads}`, getOpeningBalances, describe);
  const entry = saved.status === 'live' ? saved.data.entry : null;

  /** The saved entry whose correction is being typed. */
  const [correcting, setCorrecting] = useState<OpeningEntry | null>(null);
  const [typed, setTyped] = useState<TypedAmounts>(NOTHING_TYPED);
  const [added, setAdded] = useState<readonly string[]>([]);
  const [reason, setReason] = useState('');
  const [acceptedList, setAcceptedList] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [confirming, setConfirming] = useState<'save' | 'leave' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const editing = edits && saved.status === 'live' && (entry === null || correcting !== null);
  const { load: read, retry: readAgain } = useKeyedLoad(editing ? `${version}:${reads}:${correcting?.id ?? ''}` : null, getOpeningPreview, describe);
  // The figures of an OPENING_FIGURES_CHANGED answer stand in for those of the preview it answered.
  const [changed, setChanged] = useState<{ of: OpeningPreview; figures: Partial<OpeningFigures> } | null>(null);
  const loaded = read.status === 'live' ? read.data : null;
  const preview = loaded && changed?.of === loaded ? { ...loaded, ...changed.figures } : loaded;

  const start = correcting ? typedFromSaved(correcting) : NOTHING_TYPED;
  const dirty = editing && (reason.trim() !== '' || Object.keys({ ...start, ...typed }).some(id => (typed[id] ?? '').trim() !== (start[id] ?? '')));
  const guard = useLeaveGuard(dirty);

  function begin(next: OpeningEntry | null) {
    setCorrecting(next);
    setTyped(next ? typedFromSaved(next) : NOTHING_TYPED);
    setAdded([]);
    setReason('');
    setAcceptedList(null);
    setChecked(false);
    setNotice(undefined);
    setConfirming(null);
    setError(undefined);
  }

  function askSave(current: OpeningPreview) {
    setChecked(true);
    setNotice(undefined);
    setError(undefined);
    const accounts = current.typed_accounts.filter(account => amountProblem(account, typed[account.id] ?? '') !== null);
    const problems = [
      ...(accounts.length > 0 ? [`Raqam dekhein: ${accounts.map(account => account.name).join(', ')}.`] : []),
      ...(current.unvalued_stock.length > 0 && acceptedList !== stockListKey(current) ? ['Jin items ka rate nahi ya stock minus mein hai un ki list dekhein aur tick lagayein.'] : []),
      ...(correcting && !reason.trim() ? ['Durusti ki wajah likhein.'] : []),
    ];
    if (problems.length > 0) setNotice(problems.join(' '));
    else setConfirming('save');
  }

  async function save(current: OpeningPreview) {
    const input = {
      cut_off_at: current.cut_off_at,
      figures_hash: current.figures_hash,
      lines: openingLines(current, typed),
      accept_unvalued_stock: current.unvalued_stock.length > 0,
      ...(correcting ? { replaces_entry_id: correcting.id, reason: reason.trim() } : {}),
    };
    setSubmitting(true);
    setError(undefined);
    try {
      const answer = await saveOpeningBalances(input, keyFor(JSON.stringify(input)));
      toast.success({ title: correcting ? 'Purane baqaye durust ho gaye' : 'Purane baqaye save ho gaye', ...(answer.entry ? { detail: answer.entry.number } : {}) });
      finished();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : '';
      const details = failure instanceof ApiError ? failure.details : undefined;
      if (isStale(failure) || code === 'ENTRY_NOT_FOUND') {
        toast.error({ title: 'Pehle hi ho chuka', detail: describe(failure) });
        finished();
      } else if (code === 'OPENING_FIGURES_CHANGED' && loaded && details?.figures) {
        const figures = details.figures as OpeningFigures;
        const names = changedAccounts(current, figures);
        setChanged({ of: loaded, figures });
        setNotice(`${describe(failure)}${names.length > 0 ? ` Badla: ${names.join(', ')}.` : ''} Aap ki likhi raqam waisi hi hai.`);
        setConfirming(null);
      } else if (code === 'OPENING_UNVALUED_STOCK' && loaded && Array.isArray(details?.unvalued_stock)) {
        setChanged({ of: loaded, figures: { ...changed?.figures, unvalued_stock: details.unvalued_stock as UnvaluedStock[] } });
        setNotice(describe(failure));
        setConfirming(null);
      } else if (code === 'OPENING_FIGURES_CHANGED' || READ_AGAIN.includes(code)) {
        setNotice(describe(failure));
        setConfirming(null);
        readAgain();
      } else setError(describe(failure));
    } finally {
      setSubmitting(false);
    }
  }

  function finished() {
    begin(null);
    setReads(value => value + 1);
    onSaved();
  }

  const startDate = preview?.start_date ?? (saved.status === 'live' ? saved.data.start_date : null);
  let body: ReactNode;
  let actions: ReactNode = null;
  if (saved.status === 'error') body = <ErrorState title="Purane baqaye nahi khul sake" message={saved.message} onRetry={retrySaved} />;
  else if (saved.status === 'loading') body = <LoadingState label="Purane baqaye aa rahe hain…" rows={5} />;
  else if (!editing) {
    if (entry) {
      body = <SavedView entry={entry} />;
      if (edits) {
        actions = (
          <Button variant="secondary" onClick={() => begin(entry)}>
            Durust karein
          </Button>
        );
      }
    } else body = <p className="px-4 pb-4 text-[13.5px] text-ink-secondary">Owner ne purane baqaye abhi save nahi kiye.</p>;
  } else if (read.status === 'error') body = <ErrorState title="Purane baqaye ki raqam nahi aa saki" message={read.message} onRetry={readAgain} />;
  else if (!preview) body = <LoadingState label="Software apni list se raqam la raha hai…" rows={8} />;
  else {
    actions = (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => {
          setNotice(undefined);
          readAgain();
        }}
        disabled={submitting}
      >
        Raqam dobara layein
      </Button>
    );
    const blocked = preview.blocked_by.length > 0;
    const dropped = correcting ? droppedRows(correcting, preview) : [];
    body = (
      <>
        <div className="flex flex-col gap-3 px-4 pb-3.5">
          {blocked ? (
            <div role="alert" className="flex items-start gap-2 rounded-control bg-warning-50 px-3 py-2.5 text-[13px] text-warning-700">
              <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex flex-col gap-1">
                <b>Abhi save nahi ho sakta:</b>
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  {preview.blocked_by.map(code => (
                    <li key={code}>
                      {blockerText(code, preview)}
                      {code === 'ENTRIES_BEFORE_START' ? (
                        <>
                          {' '}
                          <Link to={ACCOUNTS_PATHS.entries} className="font-semibold underline underline-offset-2">
                            Entries kholein
                          </Link>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
          {correcting ? null : (
            <div className="flex items-start gap-2 rounded-control bg-info-50 px-3 py-2.5 text-[13px] text-info-700">
              <InfoIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex flex-col gap-1">
                <b>Save karne se pehle:</b>
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  <li>Aakhri shaam ko stock ki har jagah ki ginti karein.</li>
                  <li>Aakhri business day band karein.</li>
                  <li>Suppliers aur customers ke purane baqaye pehle un ki apni list mein likhein.</li>
                </ul>
              </div>
            </div>
          )}
          <p className="text-[13px] text-ink-secondary">
            Software ki raqam {formatDateTime(preview.cut_off_at)} tak ke record se hai. Baqi raqam {longDate(preview.start_date)} ki subah ki likhein; bank minus mein ho to raqam se pehle − lagayein.
          </p>
          {dropped.length > 0 ? (
            <ErrorBox>
              Yeh khate ab band hain, durusti mein nahi aayenge aur un ki raqam Owner ke paise mein chali jayegi: {dropped.map(row => `${row.account.name} (${figure(row.debit) || figure(row.credit)})`).join(', ')}. Rakhna ho to pehle
              &quot;Khaton ki list&quot; mein khata chalu karein.
            </ErrorBox>
          ) : null}
        </div>
        <OpeningForm
          preview={preview}
          typed={typed}
          added={added}
          checked={checked}
          disabled={submitting}
          onType={(id, text) => setTyped(current => ({ ...current, [id]: text }))}
          onAdd={id => setAdded(current => [...current, id])}
        />
        {preview.unvalued_stock.length > 0 ? (
          <UnvaluedList rows={preview.unvalued_stock} accepted={acceptedList === stockListKey(preview)} onAccept={on => setAcceptedList(on ? stockListKey(preview) : null)} />
        ) : null}
        <div className="flex flex-col gap-3 border-t border-line p-4">
          {correcting ? (
            <Input
              label="Durusti ki wajah"
              required
              value={reason}
              maxLength={REASON_MAX}
              onChange={event => setReason(event.target.value)}
              error={checked && !reason.trim() ? 'Wajah likhein.' : undefined}
              hint="Record mein rehti hai."
              disabled={submitting}
            />
          ) : null}
          {notice ? <ErrorBox>{notice}</ErrorBox> : null}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {blocked ? <span className="text-[13px] text-ink-secondary">Pehle upar likhi rukawat door karein.</span> : null}
            {correcting ? (
              <Button variant="secondary" onClick={() => (dirty ? setConfirming('leave') : begin(null))} disabled={submitting}>
                Wapas
              </Button>
            ) : null}
            <Button onClick={() => askSave(preview)} disabled={blocked || submitting}>
              {correcting ? 'Durusti save karein' : 'Purane baqaye save karein'}
            </Button>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <Block heading={startDate ? `Purane baqaye, ${longDate(startDate)} ko` : 'Purane baqaye'} id={HEADING_ID} actions={actions}>
        {body}
      </Block>
      {confirming === 'save' && preview ? (
        <ConfirmSave preview={preview} typed={typed} correcting={correcting} submitting={submitting} error={error} onSave={() => void save(preview)} onClose={() => setConfirming(null)} />
      ) : null}
      {confirming === 'leave' ? (
        <Modal
          open
          size="small"
          title="Durusti chhor dein?"
          onClose={() => setConfirming(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(null)}>
                Likhte rahein
              </Button>
              <Button variant="danger" onClick={() => begin(null)}>
                Chhor dein
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-secondary">Jo aap ne badla hai woh save nahi hua. Pehle wale baqaye waise hi rahenge.</p>
        </Modal>
      ) : null}
      <LeaveDialog guard={guard} message="Purane baqaye ki likhi hui raqam abhi save nahi hui. Page chhorne par woh khatam ho jayegi." />
    </>
  );
}

/* ---------- the table: the form and the saved view ---------- */

const amountCell = 'text-right tabular-nums';

/** The four columns of the picture; below 768 px the source goes under the name, so that the amounts stay in sight. */
function OpeningTable({ rows, total }: { rows: ReactNode; total: string }) {
  const wide = useMediaQuery('(min-width: 768px)');
  return (
    <div className="overflow-x-auto">
      <table aria-labelledby={HEADING_ID} className="w-full text-left text-sm">
        <TableHead>
          <tr>
            <TableHeaderCell className="w-[34%] md:w-[32%]">Khata</TableHeaderCell>
            {wide ? <TableHeaderCell className="w-[30%]">Raqam kahan se</TableHeaderCell> : null}
            <TableHeaderCell className="text-right max-md:px-2">Hamare paas</TableHeaderCell>
            <TableHeaderCell className="text-right">Dena hai / Owner ka</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>{rows}</TableBody>
        <tfoot className="border-t border-line-strong bg-canvas-sunken font-bold text-ink">
          <tr data-testid="opening-total">
            <th scope="row" className="px-4 py-3 text-left text-sm">
              Kul
            </th>
            {wide ? <td /> : null}
            <TableCell className={`${amountCell} max-md:px-2`}>{total}</TableCell>
            <TableCell className={amountCell}>{total}</TableCell>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function Row({ name, source, note, debit, credit, testId }: { name: ReactNode; source: string; note?: ReactNode; debit: ReactNode; credit: ReactNode; testId?: string }) {
  const wide = useMediaQuery('(min-width: 768px)');
  return (
    <tr data-testid={testId}>
      <th scope="row" className="px-4 py-3 text-left text-sm font-semibold text-ink">
        {name}
        {wide ? null : <span className="mt-0.5 block text-xs font-medium text-ink-muted">{source}</span>}
        {note ? <span className="mt-0.5 block text-xs font-medium text-ink-muted">{note}</span> : null}
      </th>
      {wide ? <TableCell className="text-ink-secondary">{source}</TableCell> : null}
      <TableCell className={`${amountCell} max-md:px-2`}>{debit}</TableCell>
      <TableCell className={amountCell}>{credit}</TableCell>
    </tr>
  );
}

/** Both amounts of a row; when both are nothing, a 0 on its own side: a list that is empty is said, not left blank. */
function amounts(debit: string, credit: string, side: 'debit' | 'credit') {
  const [left, right] = [figure(debit), figure(credit)];
  if (left || right) return { debit: left, credit: right };
  return { debit: side === 'debit' ? '0' : '', credit: side === 'credit' ? '0' : '' };
}

function SavedView({ entry }: { entry: OpeningEntry }) {
  const reads = useCan()('accounts.ledger.view');
  return (
    <>
      <p className="px-4 pb-3 text-[13px] text-ink-secondary">
        {reads ? (
          <Link to={`${ACCOUNTS_PATHS.entries}?open=${encodeURIComponent(entry.id)}`} className="font-semibold text-info-700 underline underline-offset-2">
            {entry.number}
          </Link>
        ) : (
          entry.number
        )}
        {` · save: ${entry.created_by_name ? `${entry.created_by_name}, ` : ''}${formatDateTime(entry.created_at)} · software ki raqam ${formatDateTime(entry.cut_off_at)} tak`}
      </p>
      <OpeningTable
        total={balanceText(entry.totals.debit)}
        rows={entry.rows.map(row => (
          <Row
            key={row.account.id}
            testId={`opening-${row.account.code}`}
            name={row.account.name}
            source={sourceText(row.account)}
            note={row.remark}
            {...amounts(row.debit, row.credit, typedUnder(row.account))}
          />
        ))}
      />
    </>
  );
}

interface OpeningFormProps {
  preview: OpeningPreview;
  typed: TypedAmounts;
  added: readonly string[];
  /** A save was tried: every row that stops it says so. */
  checked: boolean;
  disabled: boolean;
  onType: (accountId: string, text: string) => void;
  onAdd: (accountId: string) => void;
}

function OpeningForm({ preview, typed, added, checked, disabled, onType, onAdd }: OpeningFormProps) {
  const { rows, more } = formRows(preview, typed, added);
  const { capital, total } = openingTotals(preview, typed);
  return (
    <>
      <OpeningTable
        total={paisaText(total)}
        rows={
          <>
            {rows.map(row =>
              row.kind === 'software' ? (
                <SoftwareRow key={row.account.id} row={row} />
              ) : (
                <TypedRow key={row.account.id} account={row.account} text={typed[row.account.id] ?? ''} checked={checked} disabled={disabled} onType={text => onType(row.account.id, text)} />
              ),
            )}
            <Row testId="opening-capital" name={CAPITAL_NAME} source="Baqi raqam (khud)" {...amounts(fromPaisa(capital.debit), fromPaisa(capital.credit), 'credit')} />
          </>
        }
      />
      {more.length > 0 ? (
        <div className="grid border-t border-line p-4 md:grid-cols-2">
          <Select
            label="Khata shamil karein"
            placeholder="Khata chunein"
            options={more.map(account => ({ value: account.id, label: accountLabel(account) }))}
            value=""
            onChange={event => onAdd(event.target.value)}
            disabled={disabled}
            hint={'Jo hamare paas ho ya dena ho. Khata list mein na ho to pehle "Khaton ki list" mein banayein.'}
          />
        </div>
      ) : null}
    </>
  );
}

/** Read only; the names behind a list open under it. */
function SoftwareRow({ row: { account, row } }: { row: Extract<OpeningFormRow, { kind: 'software' }> }) {
  const [open, setOpen] = useState(false);
  const count = row.parts.length;
  return (
    <>
      <Row
        testId={`opening-${account.code}`}
        name={account.name}
        note={
          count > 0 ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${account.name}: ${count} naam`}
              onClick={() => setOpen(value => !value)}
              className="inline-flex min-h-8 items-center gap-1 rounded-control text-[13px] font-semibold text-info-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            >
              {open ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
              {count} naam
            </button>
          ) : null
        }
        source={sourceText(account)}
        {...amounts(row.debit, row.credit, typedUnder(account))}
      />
      {open ? <PartRows parts={row.parts} /> : null}
    </>
  );
}

function PartRows({ parts }: { parts: readonly OpeningPart[] }) {
  const wide = useMediaQuery('(min-width: 768px)');
  const { count, more, setSentinel } = useProgressiveRows(parts.length, 'parts');
  return (
    <>
      {parts.slice(0, count).map(part => (
        <TableRow key={part.id} className="bg-canvas-sunken">
          <td colSpan={wide ? 2 : 1} className="py-2 pl-8 pr-4 text-[13px] text-ink-secondary">
            {part.name}
          </td>
          <td className={`px-4 py-2 text-[13px] text-ink-secondary max-md:px-2 ${amountCell}`}>{figure(part.debit)}</td>
          <td className={`px-4 py-2 text-[13px] text-ink-secondary ${amountCell}`}>{figure(part.credit)}</td>
        </TableRow>
      ))}
      {more ? (
        <tr ref={setSentinel} aria-hidden="true">
          <td colSpan={wide ? 4 : 3} className="h-px" />
        </tr>
      ) : null}
    </>
  );
}

function TypedRow({ account, text, checked, disabled, onType }: { account: OpeningTypedAccount; text: string; checked: boolean; disabled: boolean; onType: (text: string) => void }) {
  const errorId = useId();
  const [left, setLeft] = useState(false);
  // While he types a figure is not wrong yet; a missing one is said only when he saves.
  const problem = checked || (left && text.trim() !== '') ? amountProblem(account, text) : null;
  const side = typedUnder(account);
  const sides = typedSides(account, text);
  const input = (
    <span className="ml-auto flex max-w-[170px] flex-col gap-1">
      <input
        aria-label={`${account.name}: raqam (Rs)`}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? errorId : undefined}
        // A phone's number keys have no minus sign; only a bank account is likely to need one.
        inputMode={account.money_kind === 'BANK' ? 'text' : 'decimal'}
        autoComplete="off"
        placeholder={account.required ? 'Lazmi' : ''}
        value={text}
        maxLength={24}
        onChange={event => onType(event.target.value)}
        onBlur={() => setLeft(true)}
        disabled={disabled}
        className={`h-10 w-full rounded-control border bg-canvas px-2.5 text-right text-sm text-ink tabular-nums outline-none placeholder:text-xs placeholder:text-ink-muted focus:border-primary-500 focus:ring-2 focus:ring-primary-100 disabled:bg-canvas-muted ${problem ? 'border-danger-600' : 'border-line-strong'}`}
      />
      {problem ? (
        <span id={errorId} role="alert" className="text-xs font-medium text-danger-600">
          {problem}
        </span>
      ) : null}
    </span>
  );
  // A minus amount belongs to the other side: it is shown there.
  const other = side === 'debit' ? sides?.credit : sides?.debit;
  const turned = other ? paisaText(other) : '';
  return <Row testId={`opening-${account.code}`} name={account.name} source={sourceText(account)} debit={side === 'debit' ? input : turned} credit={side === 'credit' ? input : turned} />;
}

/* ---------- stock without a rate, confirmation ---------- */

const LEFT_OUT = { NO_RATE: 'Rate nahi', MINUS: 'Stock minus mein' } as const;
const itemCount = (rows: readonly UnvaluedStock[]) => new Set(rows.map(row => row.item_id)).size;

function UnvaluedList({ rows, accepted, onAccept }: { rows: readonly UnvaluedStock[]; accepted: boolean; onAccept: (on: boolean) => void }) {
  return (
    <section aria-labelledby="accounts-opening-unvalued" className="flex flex-col gap-3 border-t border-line p-4">
      <h3 id="accounts-opening-unvalued" className="text-sm font-bold text-ink">
        {itemCount(rows)} items stock ki raqam mein shamil nahi
      </h3>
      <p className="text-[13px] text-ink-secondary">In ka rate nahi mila ya stock minus mein hai. Pehle rate ya ginti theek kar ke &quot;Raqam dobara layein&quot; dabayein, ya in ke baghair save karein.</p>
      <div className="max-h-80 overflow-auto rounded-control border border-line">
        <table aria-labelledby="accounts-opening-unvalued" className="w-full text-left text-sm">
          <TableHead>
            <tr>
              <TableHeaderCell>Item</TableHeaderCell>
              <TableHeaderCell>Jagah</TableHeaderCell>
              <TableHeaderCell className="text-right">Miqdar</TableHeaderCell>
              <TableHeaderCell>Kyun</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {rows.map(row => (
              <TableRow key={`${row.item_id}:${row.location_id ?? ''}`}>
                <TableCell>
                  {row.item_name} <span className="text-xs text-ink-muted">{row.item_code}</span>
                </TableCell>
                <TableCell>{row.location_name ?? 'Raaste mein'}</TableCell>
                <TableCell className={amountCell}>{formatQuantity(row.quantity).text}</TableCell>
                <TableCell>{LEFT_OUT[row.reason]}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </table>
      </div>
      <Checkbox label="In ke baghair save karein" checked={accepted} onChange={onAccept} />
    </section>
  );
}

interface ConfirmSaveProps {
  preview: OpeningPreview;
  typed: TypedAmounts;
  correcting: OpeningEntry | null;
  submitting: boolean;
  error: string | undefined;
  onSave: () => void;
  onClose: () => void;
}

function ConfirmSave({ preview, typed, correcting, submitting, error, onSave, onClose }: ConfirmSaveProps) {
  const { capital, total } = openingTotals(preview, typed);
  const left = itemCount(preview.unvalued_stock);
  const facts: [string, string][] = [
    ['Tareekh', longDate(preview.start_date)],
    ['Kul', `Rs ${paisaText(total)}`],
    [`${CAPITAL_NAME}${capital.debit > 0n ? ' (Hamare paas ki taraf)' : ''}`, `Rs ${paisaText(capital.debit || capital.credit)}`],
    ...(left > 0 ? ([['Stock mein shamil nahi', `${left} items`]] as [string, string][]) : []),
  ];
  return (
    <Modal
      open
      size="small"
      title={correcting ? 'Purane baqaye durust karein?' : 'Purane baqaye save karein?'}
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Wapas
          </Button>
          <Button onClick={onSave} loading={submitting}>
            {correcting ? 'Haan, durust karein' : 'Haan, save karein'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        <dl className="flex flex-col gap-1.5">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt>{label}</dt>
              <dd className="text-right font-bold text-ink tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p>
          {correcting
            ? `${correcting.number} ki ulti entry aur nayi entry ek saath banti hain, dono ${longDate(preview.start_date)} ki tareekh mein. Purani entry record mein rehti hai.`
            : 'Yeh ek hi dafa likhe jate hain. Ghalti ho to baad mein "Durust karein" se, wajah likh kar, theek hote hain.'}
        </p>
      </div>
    </Modal>
  );
}
