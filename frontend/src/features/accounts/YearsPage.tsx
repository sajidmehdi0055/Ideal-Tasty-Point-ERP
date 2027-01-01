import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, ErrorBox, ErrorState, Input, LoadingState, Modal, NoAccessState, PageIntro, Select, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, useToast } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';
import { addDays, karachiToday } from '../../lib/format';
import { useRequestKeys } from '../../lib/use-request-keys';
import { ReasonPrompt } from '../purchasing/purchase-orders/ReasonDialog';
import { useAnswer, useRefetchOnFocus } from '../purchasing/supplier-ledger/hooks';
import { shortDay } from '../purchasing/supplier-ledger/messages';
import { formatPlainDate } from '../stock/receiving/helpers';
import { createYear, getYears, reopenMonth, setUpAccounts } from './api';
import { balanceText, describeAccountsError, isStale, monthName, REASON_LABELS } from './messages';
import { foodBelowZero, MonthCloseDialog, MonthFiguresDialog } from './MonthClose';
import { OpeningBalances, useSeesOpening } from './OpeningBalances';
import { Block, Footnote, NotSetUp } from './parts';
import type { Month, Year } from './types';

const MONTH_OPTIONS = Array.from({ length: 12 }, (_, index) => {
  const value = String(index + 1).padStart(2, '0');
  return { value, label: monthName(`2000-${value}-01`).split(' ')[0]! };
});
const YEAR_MIN = 2000;
const YEAR_MAX = 2100;

type Asking = { kind: 'lock' | 'reopen' | 'figures'; month: Month } | { kind: 'next'; start: string } | { kind: 'setup'; start: string };

const stateBadge = (open: boolean) => <Badge tone={open ? 'success' : 'info'}>{open ? 'Khula' : 'Band'}</Badge>;

/** Why an open month has no "Mahina band karein" (contract 4: the month is over and has no waiting entry; 10.3 and 10.4b: every day and paper has its entry). */
function lockNote(month: Month): string {
  if (!month.over) return 'Mahina abhi khatam nahi hua';
  if (month.waiting_entries > 0) return `${month.waiting_entries} entry Owner ki OK ke intezar mein`;
  const papers = month.unposted_events ? `${month.unposted_events} kaghaz abhi likhe nahi gaye` : '';
  if (month.unposted_days) return `${month.unposted_days} din abhi khula hai ya likha nahi gaya${papers ? `, ${papers}` : ''}`;
  return papers || '–';
}

/**
 * Financial saal, mahine aur purane baqaye `/accounts/years` (Mahir 10.1 contract status block and 7, 10.2 contract
 * 10; picture Year). Before the set-up the Owner (`accounts.period.reopen`) gives the first month; after
 * it the years and their months, lock (`accounts.period.lock`) and reopen with a reason (Owner). The server's
 * `allowed` decides each month's button; the lock shows the food cost first (10.4b, MonthClose.tsx), and `?month=<id>`
 * opens one month (the link of its automatic entry).
 */
export function YearsPage() {
  const can = useCan();
  if (!can('accounts.ledger.view') && !can('accounts.period.lock')) {
    return <NoAccessState title="You don't have access to Years & months" who="an Owner" message={NO_PERMISSION_MESSAGE} />;
  }
  return <Years />;
}

function Years() {
  const can = useCan();
  const toast = useToast();
  const keyFor = useRequestKeys();
  const { state, value: answer, retry } = useAnswer('years', getYears, describeAccountsError);
  useRefetchOnFocus(retry);
  const [yearId, setYearId] = useState('');
  const [params, setParams] = useSearchParams();
  const [asked, setAsking] = useState<Asking | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const seesOpening = useSeesOpening();
  /** Goes up with every change of the months: the opening balances' start day may be another one. */
  const [monthsVersion, setMonthsVersion] = useState(0);
  // Once the books are set up the block stays, also while the years cannot be read again: it holds what the Owner types.
  const [setUp, setSetUp] = useState(false);
  if (!setUp && answer && answer.years.length > 0) setSetUp(true);

  const years = answer?.years ?? [];
  const today = answer?.today ?? karachiToday();
  const shown = years.find(year => year.id === yearId) ?? years.find(year => year.start_date <= today && today <= year.end_date) ?? years[years.length - 1] ?? null;
  const last = years.reduce<Year | null>((latest, year) => (latest === null || year.end_date > latest.end_date ? year : latest), null);

  const linked = params.get('month');
  const linkedMonth = linked ? years.flatMap(year => year.months).find(month => month.id === linked) : undefined;
  const asking = asked ?? (linkedMonth ? { kind: 'figures' as const, month: linkedMonth } : null);

  function close() {
    setAsking(null);
    if (linked) {
      const next = new URLSearchParams(params);
      next.delete('month');
      setParams(next, { replace: true });
    }
    setError(undefined);
  }

  function changed() {
    setMonthsVersion(value => value + 1);
    retry();
  }

  /** One write; "someone else was first" closes the question and reads the page again. */
  async function run(call: () => Promise<unknown>, done: string) {
    setSubmitting(true);
    setError(undefined);
    try {
      await call();
      close();
      toast.success({ title: done });
      changed();
    } catch (failure) {
      if (isStale(failure)) {
        close();
        toast.error({ title: 'Pehle hi ho chuka', detail: describeAccountsError(failure) });
        changed();
      } else setError(describeAccountsError(failure));
    } finally {
      setSubmitting(false);
    }
  }

  let body: ReactNode;
  if (state.status === 'error') body = <ErrorState title="Financial saal nahi khul sake" message={state.message} onRetry={retry} />;
  else if (!answer) body = <LoadingState label="Financial saal aa rahe hain…" rows={6} />;
  else if (years.length === 0) {
    body = can('accounts.period.reopen') ? <SetUpForm today={today} onStart={start => setAsking({ kind: 'setup', start })} /> : <Block><NotSetUp /></Block>;
  } else {
    body = (
      <>
        <Block heading="Financial saal" id="accounts-years">
          <div className="overflow-x-auto">
            <table aria-labelledby="accounts-years" className="w-full min-w-[560px] text-left text-sm">
              <TableHead>
                <tr>
                  <TableHeaderCell>Saal</TableHeaderCell>
                  <TableHeaderCell>Se</TableHeaderCell>
                  <TableHeaderCell>Tak</TableHeaderCell>
                  <TableHeaderCell>Halat</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {years.map(year => (
                  <TableRow key={year.id}>
                    <th scope="row" className="px-4 py-3 text-left text-sm font-bold text-ink">
                      {year.name}
                    </th>
                    <TableCell>{formatPlainDate(year.start_date)}</TableCell>
                    <TableCell>{formatPlainDate(year.end_date)}</TableCell>
                    <TableCell>{stateBadge(year.status === 'OPEN')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </table>
          </div>
        </Block>
        {shown ? (
          <Block
            heading={years.length > 1 ? `Mahine: ${shown.name}` : 'Mahine'}
            id="accounts-months"
            actions={
              years.length > 1 ? (
                <div className="w-44">
                  <Select label="Saal" options={years.map(year => ({ value: year.id, label: year.name }))} value={shown.id} onChange={event => setYearId(event.target.value)} />
                </div>
              ) : null
            }
          >
            <div className="overflow-x-auto">
              <table aria-labelledby="accounts-months" className="w-full min-w-[820px] text-left text-sm">
                <TableHead>
                  <tr>
                    <TableHeaderCell className="w-[16%]">Mahina</TableHeaderCell>
                    <TableHeaderCell className="w-[20%]">Halat</TableHeaderCell>
                    <TableHeaderCell className="w-[15%] text-right">Khane ki laagat</TableHeaderCell>
                    <TableHeaderCell>Kis ne band kiya</TableHeaderCell>
                    <TableHeaderCell className="w-[24%]">Kaam</TableHeaderCell>
                  </tr>
                </TableHead>
                <TableBody>
                  {shown.months.map(month => {
                    const name = monthName(month.start_date);
                    const who = month.changed_by_name && month.changed_at ? `${month.changed_by_name}, ${shortDay(month.changed_at)}` : '';
                    return (
                      <TableRow key={month.id}>
                        <th scope="row" className="px-4 py-3 text-left text-sm font-bold text-ink">
                          {name}
                        </th>
                        <TableCell>
                          <span className="flex flex-wrap gap-1.5">
                            {stateBadge(month.status === 'OPEN')}
                            {month.close && month.close.uncounted.length > 0 ? <Badge tone="warning">Ginti poori nahi</Badge> : null}
                            {month.close && foodBelowZero(month.close.figures) ? <Badge tone="warning">Kharcha minus mein</Badge> : null}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {month.close ? (
                            <button
                              type="button"
                              aria-label={`Khane ki laagat dekhein: ${name}, ${balanceText(month.close.figures.food_cost)}`}
                              onClick={() => setAsking({ kind: 'figures', month })}
                              className="rounded-control font-semibold underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                            >
                              {balanceText(month.close.figures.food_cost)}
                            </button>
                          ) : (
                            <span className="text-[13px] text-ink-muted">{month.status === 'OPEN' && month.over ? 'Abhi nahi' : '–'}</span>
                          )}
                        </TableCell>
                        <TableCell>{month.status === 'LOCKED' ? who : who ? `Dobara khola: ${who}${month.reason ? ` · ${month.reason}` : ''}` : ''}</TableCell>
                        <TableCell>
                          {month.allowed.lock ? (
                            <Button size="sm" variant="secondary" aria-label={`Mahina band karein: ${name}`} onClick={() => setAsking({ kind: 'lock', month })}>
                              Mahina band karein
                            </Button>
                          ) : month.allowed.reopen ? (
                            <Button size="sm" variant="secondary" aria-label={`Dobara kholein: ${name}`} onClick={() => setAsking({ kind: 'reopen', month })}>
                              Dobara kholein
                            </Button>
                          ) : (
                            <span className="text-[13px] text-ink-muted">
                              {month.status === 'OPEN' && can('accounts.period.lock') && shown.status === 'OPEN' ? lockNote(month) : '–'}
                              {month.status === 'OPEN' && can('accounts.period.lock') && shown.status === 'OPEN' && (month.unposted_days || month.unposted_events) && month.over ? (
                                <>
                                  {' '}
                                  <button
                                    type="button"
                                    aria-label={`Kya baqi hai: ${name}`}
                                    onClick={() => setAsking({ kind: 'lock', month })}
                                    className="rounded-control font-semibold text-info-700 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                                  >
                                    Kya baqi hai
                                  </button>
                                </>
                              ) : null}
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </table>
            </div>
          </Block>
        ) : null}
      </>
    );
  }

  const confirm = (title: string, text: ReactNode, label: string, call: () => Promise<unknown>, done: string) => (
    <Modal
      open
      size="small"
      title={title}
      onClose={close}
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={submitting}>
            Wapas
          </Button>
          <Button onClick={() => void run(call, done)} loading={submitting}>
            {label}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-secondary">
        {error ? <ErrorBox>{error}</ErrorBox> : null}
        {text}
      </div>
    </Modal>
  );

  let overlay: ReactNode = null;
  if (asking?.kind === 'lock') {
    const done = () => {
      close();
      changed();
    };
    overlay = <MonthCloseDialog key={asking.month.id} month={asking.month} onClose={close} onLocked={done} onStale={done} />;
  } else if (asking?.kind === 'figures') {
    overlay = <MonthFiguresDialog month={asking.month} onClose={close} />;
  } else if (asking?.kind === 'reopen') {
    const name = monthName(asking.month.start_date);
    overlay = (
      <ReasonPrompt
        title={`${name} dobara kholein?`}
        explain="Khule mahine mein phir se entry ho sakti hai. Wajah record mein rehti hai."
        keepLabel="Wapas"
        confirmLabel="Dobara kholein"
        hint="Lazmi. Record mein rehti hai."
        labels={REASON_LABELS}
        describe={describeAccountsError}
        onSubmit={async reason => {
          try {
            await reopenMonth(asking.month.id, reason, keyFor(`reopen:${asking.month.id}:${reason}`));
            toast.success({ title: `${name} dobara khul gaya` });
          } catch (failure) {
            if (!isStale(failure)) throw failure;
            toast.error({ title: 'Pehle hi ho chuka', detail: describeAccountsError(failure) });
          }
          close();
          changed();
        }}
        onClose={close}
      />
    );
  } else if (asking?.kind === 'next') {
    overlay = confirm(
      'Agla financial saal banayein?',
      <p>Naya saal {formatPlainDate(asking.start)} se shuru hoga (July se June) aur us ke mahine saath hi ban jayenge.</p>,
      'Saal banayein',
      () => createYear(asking.start, keyFor(`year:${asking.start}`)),
      'Agla financial saal ban gaya',
    );
  } else if (asking?.kind === 'setup') {
    overlay = confirm(
      `${formatPlainDate(asking.start)} se hisaab shuru karein?`,
      <p>Chart of accounts aur pehla financial saal ban jayenge. Yeh ek hi dafa hota hai: shuru ki tareekh baad mein nahi badalti.</p>,
      'Haan, shuru karein',
      () => setUpAccounts(asking.start, keyFor(`setup:${asking.start}`)),
      'Hisaab shuru ho gaya',
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageIntro
        title="Financial saal aur purane baqaye"
        description="Band mahine ya saal mein koi nayi entry nahi ho sakti."
        actions={last && can('accounts.period.lock') ? <Button variant="secondary" onClick={() => setAsking({ kind: 'next', start: addDays(last.end_date, 1) })}>Agla saal banayein</Button> : null}
      />
      {body}
      {setUp && seesOpening ? <OpeningBalances version={monthsVersion} onSaved={retry} /> : null}
      {setUp ? (
        <Footnote>
          {seesOpening ? 'Purane baqaye ek dafa likhe jate hain, us subah jab hisaab shuru ho. Customers, suppliers aur stock ki raqam software apni list se khud uthata hai. ' : ''}
          Mahine tarteeb se band hote hain: pehle December, phir January. Koi kaghaz ya din abhi hisaab mein na laga ho to button ki jagah us ka naam aata hai. Band mahina sirf Owner dobara khol sakta hai, wajah likh kar.
        </Footnote>
      ) : null}
      {overlay}
    </div>
  );
}

/** The first-time set-up: the Owner gives the month the books start in; the start date is its first day. */
function SetUpForm({ today, onStart }: { today: string; onStart: (start: string) => void }) {
  const [month, setMonth] = useState(today.slice(5, 7));
  const [year, setYear] = useState(today.slice(0, 4));
  const yearNumber = /^\d{4}$/.test(year) ? Number(year) : null;
  const [error, setError] = useState<string>();
  return (
    <Block heading="Hisaab shuru karein" id="accounts-setup">
      <form
        aria-label="Hisaab shuru karein"
        noValidate
        onSubmit={event => {
          event.preventDefault();
          if (yearNumber === null || yearNumber < YEAR_MIN || yearNumber > YEAR_MAX) return setError(`Saal ${YEAR_MIN} se ${YEAR_MAX} ke darmiyan likhein.`);
          setError(undefined);
          onStart(`${year}-${month}-01`);
        }}
        className="flex flex-col gap-4 px-4 pb-4"
      >
        <p className="text-[13.5px] leading-relaxed text-ink-secondary">
          Owner woh mahina deta hai jis se hisaab shuru hota hai; shuru ki tareekh us mahine ka pehla din hoti hai. Pehla financial saal agle 30 June ko khatam hota hai, us ke baad har saal 1 July se 30 June. Khaton
          ki list aur pehle saal ke mahine saath hi ban jate hain.
        </p>
        <div className="grid max-w-xl grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_auto] sm:items-start">
          <Select label="Shuru ka mahina" options={MONTH_OPTIONS} value={month} onChange={event => setMonth(event.target.value)} />
          <Input label="Saal" inputMode="numeric" maxLength={4} value={year} onChange={event => setYear(event.target.value)} error={error} />
          <Button type="submit" className="sm:mt-[26px]">
            Hisaab shuru karein
          </Button>
        </div>
      </form>
    </Block>
  );
}
