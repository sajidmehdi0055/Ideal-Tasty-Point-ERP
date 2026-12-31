import { Badge, Input, Select } from '../../../design-system/components';
import { addDays, isValidCalendarDate, karachiToday } from '../../../lib/format';
import type { CustomerDetail, CustomerSpecialDay } from '../types';

/** CRM-4 (docs/engineering/crm-4-special-days-contract.md 5): the birthday and the two named days, on the page and in the Customers form. */
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_OPTIONS = [{ value: '', label: 'mahina' }, ...MONTH_NAMES.map((label, index) => ({ value: String(index + 1).padStart(2, '0'), label }))];
export const DAY_NAME_MAX = 60;

/** "14 March" of "03-14". */
export const monthDayText = (monthDay: string) => `${Number(monthDay.slice(3))} ${MONTH_NAMES[Number(monthDay.slice(0, 2)) - 1] ?? ''}`;

export interface DayDraft { name: string; day: string; month: string; year: string }
export interface DaysDraft { birthday: DayDraft; named: [DayDraft, DayDraft] }
type Saved = Partial<Pick<CustomerDetail, 'birthday' | 'special_days' | 'date_of_birth'>> | null;
const draftOf = (monthDay: string | undefined | null, name = '', year = ''): DayDraft =>
  ({ name, day: monthDay ? String(Number(monthDay.slice(3))) : '', month: monthDay?.slice(0, 2) ?? '', year });

export function daysDraftOf(customer: Saved): DaysDraft {
  const [first, second] = customer?.special_days ?? [];
  const born = customer?.date_of_birth;
  return {
    birthday: born ? draftOf(born.slice(5), '', born.slice(0, 4)) : draftOf(customer?.birthday),
    named: [draftOf(first?.day, first?.name), draftOf(second?.day, second?.name)],
  };
}

const NO_SUCH_DAY = 'Yeh tareekh nahi hoti.';
/** MM-DD, '' when nothing is written, null when it is half written or no day (29 February is one). */
function monthDayOf({ day, month }: DayDraft): string | null {
  if (day.trim() === '' && month === '') return '';
  if (!/^\d{1,2}$/.test(day.trim()) || month === '') return null;
  const monthDay = `${month}-${day.trim().padStart(2, '0')}`;
  return isValidCalendarDate(`2000-${monthDay}`) ? monthDay : null;
}
const halfOrWrong = (draft: DayDraft) => (draft.day.trim() === '' || draft.month === '' ? 'Din aur mahina dono likhein.' : NO_SUCH_DAY);

function birthdayError(draft: DayDraft, today: string): string | undefined {
  const monthDay = monthDayOf(draft);
  const year = draft.year.trim();
  if (monthDay === null || (monthDay === '' && year !== '')) return halfOrWrong(draft);
  if (year === '') return undefined;
  const date = `${year}-${monthDay}`;
  if (!/^\d{4}$/.test(year) || year < '1900' || date > today) return 'Saal 1900 se aaj tak ka likhein, jaise 1990.';
  return isValidCalendarDate(date) ? undefined : NO_SUCH_DAY;
}
function namedError(draft: DayDraft): string | undefined {
  const monthDay = monthDayOf(draft);
  const name = draft.name.trim();
  if (monthDay === '' && name === '') return undefined;
  if (name === '') return 'Is din ka naam likhein.';
  if (name.length > DAY_NAME_MAX) return `Naam zyada se zyada ${DAY_NAME_MAX} harf.`;
  return monthDay ? undefined : halfOrWrong(draft);
}
export interface DaysErrors { birthday?: string | undefined; named: [string | undefined, string | undefined] }
export const validateDays = (draft: DaysDraft, today: string = karachiToday()): DaysErrors =>
  ({ birthday: birthdayError(draft.birthday, today), named: [namedError(draft.named[0]), namedError(draft.named[1])] });

/** What a valid draft says: the birthday in the one or the other field, never both. */
export function daysValues(draft: DaysDraft): { date_of_birth: string | null; birthday: string | null; special_days: CustomerSpecialDay[] } {
  const monthDay = monthDayOf(draft.birthday) || null;
  const year = draft.birthday.year.trim();
  return {
    date_of_birth: monthDay && year ? `${year}-${monthDay}` : null,
    birthday: monthDay && !year ? monthDay : null,
    special_days: draft.named.flatMap(row => {
      const day = monthDayOf(row);
      return day && row.name.trim() ? [{ name: row.name.trim(), day }] : [];
    }),
  };
}

function Fields({ label, draft, onChange, error, withYear, disabled }: {
  label: string; draft: DayDraft; onChange: (change: Partial<DayDraft>) => void; error: string | undefined; withYear?: boolean; disabled: boolean;
}) {
  const touched = Boolean(draft.name || draft.day || draft.month || draft.year);
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className={withYear ? 'mb-1 text-[13.5px] font-bold text-ink' : 'sr-only'}>{withYear ? label : `${label} aur tareekh`}</legend>
      <div className={`grid items-end gap-2 ${withYear ? 'grid-cols-[72px_minmax(0,1fr)_110px]' : 'grid-cols-[72px_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_72px_130px]'}`}>
        {withYear ? null : (
          <div className="col-span-2 sm:col-span-1">
            <Input label={label} value={draft.name} maxLength={DAY_NAME_MAX + 10} onChange={event => onChange({ name: event.target.value })} placeholder="Jaise: bete ki salgirah" autoComplete="off" />
          </div>
        )}
        <Input label="Din" value={draft.day} inputMode="numeric" maxLength={2} onChange={event => onChange({ day: event.target.value })} placeholder="din" autoComplete="off" />
        <Select label="Mahina" value={draft.month} options={MONTH_OPTIONS} onChange={event => onChange({ month: event.target.value })} />
        {withYear ? <Input label="Saal (marzi se)" value={draft.year} inputMode="numeric" maxLength={4} onChange={event => onChange({ year: event.target.value })} placeholder="1990" autoComplete="off" /> : null}
      </div>
      {touched && error ? <p role="alert" className="mt-1 text-[13px] font-medium text-danger-700">{error}</p> : null}
    </fieldset>
  );
}

/** `named`: the two own days, only for who may write them (R-4). */
export function DaysFields({ draft, onChange, errors, named, disabled }: {
  draft: DaysDraft; onChange: (draft: DaysDraft) => void; errors: DaysErrors; named: boolean; disabled: boolean;
}) {
  const setNamed = (index: 0 | 1, change: Partial<DayDraft>) => {
    const next: DaysDraft['named'] = [...draft.named];
    next[index] = { ...next[index], ...change };
    onChange({ ...draft, named: next });
  };
  return (
    <div className="flex flex-col gap-3 rounded-control border border-line px-3 py-2.5" data-testid="days-fields">
      <Fields label="Salgirah" withYear draft={draft.birthday} onChange={change => onChange({ ...draft, birthday: { ...draft.birthday, ...change } })} error={errors.birthday} disabled={disabled} />
      {named ? ([0, 1] as const).map(index => (
        <Fields key={index} label={`Khaas din ${index + 1} ka naam`} draft={draft.named[index]} onChange={change => setNamed(index, change)} error={errors.named[index]} disabled={disabled} />
      )) : null}
      <p className="text-[13px] text-ink-secondary">
        {named ? 'Khaas din ke liye sirf din aur mahina. ' : ''}Salgirah mein saal likhna zaroori nahi. Khali chhor dein to woh din hat jata hai.
      </p>
    </div>
  );
}

/** The left card of the customer's page; nothing when no day is known. */
export function DaysCard({ customer }: { customer: CustomerDetail }) {
  const today = karachiToday();
  const birthday = customer.date_of_birth?.slice(5) ?? customer.birthday;
  const rows = [
    ...(birthday ? [{ name: 'Salgirah', day: birthday, year: customer.date_of_birth?.slice(0, 4) ?? '' }] : []),
    ...(customer.special_days ?? []).map(row => ({ ...row, year: '' })),
  ];
  if (rows.length === 0) return null;
  // 29 February shows on 28 February in a year without it (R-7).
  const isOn = (day: string, date: string) => date.slice(5) === day || (day === '02-29' && date.endsWith('-02-28') && !isValidCalendarDate(`${date.slice(0, 4)}-02-29`));
  return (
    <div data-testid="customer-days">
      <div className="mb-1 text-[12px] font-semibold text-ink-muted">Khaas din</div>
      <ul className="flex flex-col gap-1.5 text-[14px]">
        {rows.map((row, index) => (
          <li key={index} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="min-w-0 break-words text-ink">{row.name}</span>
            <span className="flex items-center gap-2 font-semibold text-ink">
              {isOn(row.day, today) ? <Badge tone="warning">Aaj</Badge> : isOn(row.day, addDays(today, 1)) ? <Badge tone="warning">Kal</Badge> : null}
              {monthDayText(row.day)}{row.year ? ` ${row.year}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
