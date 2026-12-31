import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, ErrorState, Input, LoadingState, LoadMore, NoAccessState, PageIntro, Select, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { karachiToday } from '../../lib/format';
import { newIdempotencyKey } from '../../lib/idempotency';
import { setNavBadge } from '../../lib/nav-badges';
import { usePagedList } from '../../lib/paging';
import { useMediaQuery } from '../../lib/use-media-query';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { shortDay } from '../purchasing/supplier-ledger/messages';
import { ExportButtons } from '../purchasing/supplier-ledger/parts';
import { formatPlainDate } from '../stock/receiving/helpers';
import { createSortEntry, downloadToSortCsv, getSortPairs, getToSort, listAccounts } from './api';
import { RANGE_ERROR } from './LedgerPage';
import { ACCOUNTS_PATHS, balanceText, describeAccountsError, describeSortError, figure, rangeText, STATE_CHIP } from './messages';
import { Block, Footnote, NotSetUp, Tabs } from './parts';
import { PairsBlock } from './PairsBlock';
import { SortForm } from './SortForm';
import { canPick, EMPTY_DRAFT, isOut, lineReason, lineTitle, newPick, pairDate, pairId, pairInput, READ_AGAIN, type SortDraft } from './to-sort';
import type { SortInput, SortPair, ToSortAccount, ToSortFilters, ToSortLine, ToSortPage as Answer, ToSortTotal } from './types';

export const TO_SORT_PAGE_SIZE = 50;

/**
 * The headings of the two amounts. Cash: the words of picture Sort. Bank: a customer's online payment stands on the same
 * side as cash that went out (only its account is unknown), so "gaya / aaya" of a bank would be wrong there.
 */
const SIDES: Record<ToSortAccount, { out: string; in: string }> = {
  CASH: { out: 'Galle se gaya', in: 'Galle mein aaya' },
  BANK: { out: 'Kahan gaya?', in: 'Kahan se aaya?' },
};
const TAB_NAMES: Record<ToSortAccount, string> = { CASH: 'Cash', BANK: 'Bank' };
const STATE_OPTIONS = [
  { value: 'OPEN', label: 'Jo baqi hai' },
  { value: 'ALL', label: 'Sab' },
];
const num = 'text-right tabular-nums';
const LEFT_WORDS: Record<ToSortAccount, { out: string; in: string }> = {
  CASH: { out: 'gaya', in: 'aaya' },
  BANK: { out: 'kahan gaya?', in: 'kahan se aaya?' },
};
const leftTexts = (total: ToSortTotal) => [
  ...(figure(total.left_debit) ? [`${figure(total.left_debit)} ${LEFT_WORDS[total.account].out}`] : []),
  ...(figure(total.left_credit) ? [`${figure(total.left_credit)} ${LEFT_WORDS[total.account].in}`] : []),
];

/**
 * To sort `/accounts/to-sort` (Mahir 10.3 contract 6, 9; picture Sort): the money the software could not place. Seen with
 * `accounts.ledger.view` or `accounts.entry.record`, sorted with the latter (PKQ-260: the Manager sees this list only and
 * his entry waits for the Owner). Over the Cash list the pairs the software proposes (10.4b contract 3; picture Pairs). Nothing is read here that needs more than those two.
 */
export function ToSortPage() {
  const can = useCan();
  if (!can('accounts.entry.record') && !can('accounts.ledger.view')) {
    return <NoAccessState title="You don't have access to To sort" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ToSort />;
}

function ToSort() {
  const can = useCan();
  const toast = useToast();
  const writes = can('accounts.entry.record');
  const seesEntries = can('accounts.ledger.view');
  const wide = useMediaQuery('(min-width: 768px)');
  const [tab, setTab] = useState<ToSortAccount>('CASH');
  const [show, setShow] = useState<'OPEN' | 'ALL'>('OPEN');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // One form per account: the other tab, a filter or a new reading never loses what was chosen and typed.
  const [drafts, setDrafts] = useState<Record<ToSortAccount, SortDraft>>({ CASH: EMPTY_DRAFT, BANK: EMPTY_DRAFT });
  const [saving, setSaving] = useState<Record<ToSortAccount, boolean>>({ CASH: false, BANK: false });
  const [refusals, setRefusals] = useState<Partial<Record<ToSortAccount, string | undefined>>>({});
  /** The key of every body that was sent and not answered as saved: sent again, the server knows it. */
  const keys = useRef(new Map<string, string>());
  async function send(input: SortInput) {
    const body = JSON.stringify(input);
    const key = keys.current.get(body) ?? newIdempotencyKey();
    keys.current.set(body, key);
    const saved = await createSortEntry(input, key);
    // The same part of a line may be sorted a second time: that is a new entry with a new key.
    keys.current.delete(body);
    return saved;
  }
  /** The pairs the software proposes: what is being saved, what was refused, and today's date once the server said the day is locked. */
  const [pairSaving, setPairSaving] = useState<ReadonlySet<string>>(new Set());
  const [pairRefusals, setPairRefusals] = useState<Readonly<Record<string, string | undefined>>>({});
  const [pairDates, setPairDates] = useState<Readonly<Record<string, string>>>({});
  const formRef = useRef<HTMLDivElement>(null);

  const rangeError = from && to && from > to ? RANGE_ERROR : undefined;
  // A wrong range asks the server nothing new: the last right one stays on screen.
  const [range, setRange] = useState({ from, to });
  if (!rangeError && (range.from !== from || range.to !== to)) setRange({ from, to });
  const filters: ToSortFilters = { account: tab, state: show, ...(range.from ? { from: range.from } : {}), ...(range.to ? { to: range.to } : {}) };

  const chart = useAnswer('accounts', listAccounts, describeAccountsError);
  const { state, loadMore, retry } = usePagedList<Answer>(
    JSON.stringify(filters),
    async cursor => {
      const page = await getToSort(filters, cursor ? { limit: TO_SORT_PAGE_SIZE, cursor } : { limit: TO_SORT_PAGE_SIZE });
      return { rows: [page], nextCursor: page.next_cursor };
    },
    describeAccountsError,
  );
  const pairs = useAnswer('pairs', getSortPairs, describeAccountsError);
  const { retry: readPairs } = pairs;
  const readAgain = useCallback(() => {
    retry();
    readPairs();
  }, [retry, readPairs]);
  useRefetchOnFocus(readAgain);

  async function confirmPair(pair: SortPair) {
    const id = pairId(pair);
    if (pairSaving.has(id)) return;
    setPairSaving(current => new Set(current).add(id));
    setPairRefusals(current => ({ ...current, [id]: undefined }));
    const date = pairDates[id] ?? pairDate(pair);
    try {
      const saved = await send(pairInput(pair, date));
      toast.success({ title: `${saved.number}: ${STATE_CHIP[saved.state].label}`, detail: saved.narration });
      // They are sorted now: the form under the list must not hold them any longer.
      setDrafts(current => ({ ...current, CASH: { ...current.CASH, picks: current.CASH.picks.filter(pick => !pair.lines.some(line => line.line_id === pick.line.line_id)) } }));
      readAgain();
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : '';
      const today = karachiToday();
      if (READ_AGAIN.includes(code)) {
        toast.error({ title: 'Yeh do ab barabar nahi ho sakte', detail: describeSortError(failure) });
        readAgain();
      } else if (code === 'MONTH_LOCKED' && date < today) {
        setPairDates(current => ({ ...current, [id]: today }));
        setPairRefusals(current => ({ ...current, [id]: `${describeSortError(failure)} Ab entry aaj ki tareekh mein lagegi: theek ho to "Haan, barabar" dobara dabayein.` }));
      } else setPairRefusals(current => ({ ...current, [id]: describeSortError(failure) }));
    } finally {
      setPairSaving(current => new Set([...current].filter(entry => entry !== id)));
    }
  }

  const proposed = pairs.value ?? [];
  const pages = state.status === 'live' ? state.rows : [];
  const totals = pages[0]?.totals ?? null;
  const total = totals?.find(entry => entry.account === tab) ?? null;
  const lines = [...new Map(pages.flatMap(page => page.lines).map(line => [line.line_id, line])).values()];
  const more = state.status === 'live' && state.nextCursor ? state.more : null;
  const openLines = totals && show === 'OPEN' && !range.from && !range.to ? totals.reduce((sum, entry) => sum + entry.lines, 0) : null;
  useEffect(() => {
    if (openLines !== null) setNavBadge(ACCOUNTS_PATHS.toSort, openLines);
  }, [openLines]);

  // The chosen lines with the figures just read: someone else may have sorted a part meanwhile.
  const stored = drafts[tab];
  const draft: SortDraft = { ...stored, picks: stored.picks.map(pick => ({ ...pick, line: lines.find(line => line.line_id === pick.line.line_id) ?? pick.line })) };
  const setDraft = (update: (current: SortDraft) => SortDraft) => setDrafts(current => ({ ...current, [tab]: update(current[tab]) }));
  const picked = (line: ToSortLine) => draft.picks.some(pick => pick.line.line_id === line.line_id);
  const toggle = (line: ToSortLine) =>
    setDraft(current => {
      const on = current.picks.some(pick => pick.line.line_id === line.line_id);
      return { ...current, picks: on ? current.picks.filter(pick => pick.line.line_id !== line.line_id) : [...current.picks, newPick(line)] };
    });

  const sides = SIDES[tab];
  const box = (line: ToSortLine) => (
    <input
      type="checkbox"
      aria-label={`${shortDay(line.date)} ${lineTitle(line)}${lineReason(line) ? `, ${lineReason(line)}` : ''} chunein`}
      checked={picked(line)}
      disabled={saving[tab] || (!picked(line) && !canPick(line))}
      onChange={() => toggle(line)}
      className="h-5 w-5 cursor-pointer rounded accent-action focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50"
    />
  );
  const number = (line: ToSortLine) =>
    seesEntries ? (
      <Link to={`${ACCOUNTS_PATHS.entries}?open=${encodeURIComponent(line.entry_id)}`} className="underline underline-offset-2">
        {line.entry_number}
      </Link>
    ) : (
      line.entry_number
    );
  const waiting = (line: ToSortLine) => (
    <>
      {figure(line.waiting_amount) ? (
        <span className="flex flex-col items-end gap-1">
          {figure(line.waiting_amount)}
          <Badge tone="warning">Owner ki OK</Badge>
        </span>
      ) : null}
      {line.reversal_waiting ? <Badge tone="info">Ulti entry, OK baqi</Badge> : null}
    </>
  );
  const small = 'block text-xs font-medium text-ink-muted';
  const age = (line: ToSortLine) => (line.days_old > 0 ? `${line.days_old} din purani` : 'Aaj ki');

  const wideTable = () => (
    <table aria-label={`To sort: ${TAB_NAMES[tab]}`} className="w-full min-w-[900px] text-left text-sm">
      <TableHead>
        <tr>
          {writes ? <TableHeaderCell className="w-[76px]">Chunein</TableHeaderCell> : null}
          <TableHeaderCell className="w-[110px]">Tareekh</TableHeaderCell>
          <TableHeaderCell>Kya hua</TableHeaderCell>
          <TableHeaderCell>Wajah</TableHeaderCell>
          <TableHeaderCell className="text-right">{sides.out}</TableHeaderCell>
          <TableHeaderCell className="text-right">{sides.in}</TableHeaderCell>
          <TableHeaderCell className="text-right">Sort hua</TableHeaderCell>
          <TableHeaderCell className="text-right">Intezar</TableHeaderCell>
          <TableHeaderCell className="text-right">Baqi</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        {lines.map(line => (
          <TableRow key={line.line_id} className={picked(line) ? 'bg-info-50' : ''}>
            {writes ? <TableCell>{box(line)}</TableCell> : null}
            <TableCell className="whitespace-nowrap font-semibold">
              {shortDay(line.date)}
              <span className={small}>{age(line)}</span>
            </TableCell>
            <TableCell className="font-semibold">
              {lineTitle(line)}
              <span className={small}>{number(line)}</span>
            </TableCell>
            <TableCell className="[overflow-wrap:anywhere]">{lineReason(line)}</TableCell>
            <TableCell className={num}>{figure(line.debit)}</TableCell>
            <TableCell className={num}>{figure(line.credit)}</TableCell>
            <TableCell className={num}>{figure(line.sorted_amount)}</TableCell>
            <TableCell className={num}>{waiting(line)}</TableCell>
            <TableCell className={`${num} font-bold`}>{balanceText(line.left_amount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
      {total ? (
        <tfoot className="border-t border-line-strong bg-canvas-sunken font-bold text-ink">
          <tr data-testid="to-sort-total">
            <th scope="row" colSpan={writes ? 4 : 3} className="px-4 py-3 text-left text-sm">
              Kul
            </th>
            <TableCell className={num}>{figure(total.debit)}</TableCell>
            <TableCell className={num}>{figure(total.credit)}</TableCell>
            <TableCell className={num}>{figure(total.sorted)}</TableCell>
            <TableCell className={num}>{figure(total.waiting)}</TableCell>
            <TableCell className={num}>
              {leftTexts(total).map(text => (
                <span key={text} className="block whitespace-nowrap">
                  {text}
                </span>
              ))}
              {leftTexts(total).length === 0 ? '0' : null}
            </TableCell>
          </tr>
        </tfoot>
      ) : null}
    </table>
  );

  /** Phone: one card per line, so that the choice and what is left stand together. */
  const narrowList = () => (
    <>
      <ul aria-label={`To sort: ${TAB_NAMES[tab]}`} className="flex flex-col divide-y divide-line">
        {lines.map(line => (
          <li key={line.line_id} className={`flex gap-3 px-4 py-3 ${picked(line) ? 'bg-info-50' : ''}`}>
            {writes ? <span className="pt-0.5">{box(line)}</span> : null}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm text-ink">
              <b>{lineTitle(line)}</b>
              {lineReason(line) ? <span className="[overflow-wrap:anywhere]">{lineReason(line)}</span> : null}
              <span className={small}>
                {shortDay(line.date)} · {age(line)} · {number(line)}
              </span>
              {figure(line.sorted_amount) ? <span className={small}>Sort hua {figure(line.sorted_amount)}</span> : null}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1 text-sm tabular-nums text-ink">
              <span className="text-xs font-medium text-ink-muted">{isOut(line) ? sides.out : sides.in}</span>
              <span>{figure(isOut(line) ? line.debit : line.credit)}</span>
              {waiting(line)}
              <b>Baqi {balanceText(line.left_amount)}</b>
            </div>
          </li>
        ))}
      </ul>
      {total ? (
        <p data-testid="to-sort-total" className="flex justify-between gap-3 border-t border-line-strong bg-canvas-sunken px-4 py-3 text-sm font-bold text-ink">
          <span>Kul baqi</span>
          <span className="tabular-nums">{leftTexts(total).join(' · ') || '0'}</span>
        </p>
      ) : null}
    </>
  );

  let body: ReactNode;
  if (chart.value?.length === 0) body = <NotSetUp />;
  else if (state.status === 'error') body = <ErrorState title="To sort ki list nahi khul saki" message={state.message} onRetry={retry} />;
  else if (state.status === 'loading') body = <LoadingState label="To sort ki list aa rahi hai…" rows={6} />;
  else if (lines.length === 0) {
    const filtered = range.from !== '' || range.to !== '';
    body = (
      <p className="px-4 py-10 text-center text-[13.5px] text-ink-secondary">
        {filtered ? 'In tareekhon mein koi line nahi.' : show === 'OPEN' ? 'Kuch sort karna baqi nahi.' : 'Yahan abhi tak koi line nahi aayi.'}
      </p>
    );
  } else body = <div className="overflow-x-auto">{wide ? wideTable() : narrowList()}</div>;

  let form: ReactNode = null;
  if (writes && draft.picks.length > 0) {
    if (chart.state.status === 'error') form = <ErrorState title="Chart of accounts nahi khul saki" message={chart.state.message} onRetry={chart.retry} />;
    else if (!chart.value) form = <Block><LoadingState label="Form aa raha hai…" rows={3} /></Block>;
    else {
      form = (
        <SortForm
          key={tab}
          account={tab}
          accounts={chart.value}
          draft={draft}
          onDraft={setDraft}
          submitting={saving[tab]}
          onSubmitting={on => setSaving(current => ({ ...current, [tab]: on }))}
          formError={refusals[tab]}
          onFormError={error => setRefusals(current => ({ ...current, [tab]: error }))}
          onSend={send}
          onRead={readAgain}
        />
      );
    }
  }

  const count = (account: ToSortAccount) => totals?.find(entry => entry.account === account)?.lines;
  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="To sort"
        description={
          proposed.length > 0
            ? 'Supplier ko galle se diya paisa do jagah likha jata hai. Yahan dono ko ek dafa barabar kar dein.'
            : 'Woh paisa jis ka software ko pata nahi ke kahan gaya ya kahan se aaya.'
        }
        actions={
          <ExportButtons
            describe={describeAccountsError}
            download={() => downloadToSortCsv(filters)}
            print={
              total
                ? {
                    title: `To sort: ${TAB_NAMES[tab]}`,
                    lines: [
                      `${show === 'OPEN' ? 'Jo baqi hai' : 'Sab'} · ${range.from || range.to ? rangeText(range.from, range.to) : 'har tareekh'}`,
                      ...(more ? [`Sirf pehli ${lines.length} lines; Kul sab ka hai. Poori list CSV mein hai.`] : []),
                    ],
                    tables: [
                      {
                        columns: [
                          { label: 'Tareekh' }, { label: 'Entry' }, { label: 'Kya hua' }, { label: 'Wajah' }, { label: sides.out, right: true }, { label: sides.in, right: true },
                          { label: 'Sort hua', right: true }, { label: 'Intezar', right: true }, { label: 'Baqi', right: true },
                        ],
                        rows: lines.map(line => [
                          formatPlainDate(line.date), line.entry_number, lineTitle(line), lineReason(line), figure(line.debit), figure(line.credit), figure(line.sorted_amount), figure(line.waiting_amount),
                          balanceText(line.left_amount),
                        ]),
                        foot: ['Kul', '', '', '', figure(total.debit), figure(total.credit), figure(total.sorted), figure(total.waiting), leftTexts(total).join(', ') || '0'],
                      },
                    ],
                  }
                : null
            }
          />
        }
      />
      <Tabs label="Cash ya bank" value={tab} options={(['CASH', 'BANK'] as const).map(value => ({ value, label: count(value) === undefined ? TAB_NAMES[value] : `${TAB_NAMES[value]} (${count(value)})` }))} onChange={setTab} />
      {tab === 'CASH' && pairs.state.status === 'error' ? <ErrorState title="Barabar lagne wali lines nahi khul sakin" message={pairs.state.message} onRetry={readPairs} /> : null}
      {tab === 'CASH' && proposed.length > 0 ? <PairsBlock pairs={proposed} onConfirm={writes ? pair => void confirmPair(pair) : null} saving={pairSaving} refusals={pairRefusals} /> : null}
      <form aria-label="Filter" onSubmit={event => event.preventDefault()} className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:max-w-3xl">
        <Select label="Dikhayein" options={STATE_OPTIONS} value={show} onChange={event => setShow(event.target.value === 'ALL' ? 'ALL' : 'OPEN')} />
        <Input label="Kab se" type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} error={rangeError} className="bg-canvas" />
        <Input label="Kab tak" type="date" value={to} onChange={event => setTo(event.target.value)} className="bg-canvas" />
      </form>
      <Block {...(tab === 'CASH' && proposed.length > 0 ? { heading: 'Sab lines', id: 'sort-lines' } : {})}>
        {body}
        {more && lines.length > 0 ? <LoadMore noun="lines" state={more} onLoadMore={loadMore} /> : null}
      </Block>
      {form && lines.length > 8 ? (
        <div className="sticky bottom-3 z-10 flex justify-center">
          <Button
            onClick={() => {
              formRef.current?.scrollIntoView({ block: 'start' });
              formRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
            }}
          >
            Sort karein ({draft.picks.length} chuni)
          </Button>
        </div>
      ) : null}
      {form ? <div ref={formRef}>{form}</div> : null}
      <Footnote>
        {tab === 'CASH' && proposed.length > 0
          ? 'Software sirf mashwara deta hai: raqam barabar ho aur do din ke andar ho. Khud kabhi nahi jorta; alag hon to chhor dein. Manager ya Accountant "Haan" kare to entry Owner ki OK ke baad lagti hai. '
          : ''}
        Ek line thori thori bhi sort ho sakti hai. Agar ek taraf se paisa gaya aur doosri taraf wohi paisa aaya, to dono lines chun kar aapas mein barabar kar dein.
      </Footnote>
    </div>
  );
}
