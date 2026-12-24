import { SearchField, Select } from '../../../design-system/components';
import { addDays, formatDate, karachiDayKey, karachiToday } from '../../../lib/format';
import type { CustomerWho } from '../api';
import { dayMonth } from '../reports/sales-format';
import type { CustomerLabels } from '../types';

/** Mahir 9.4 (docs/engineering/mahir-9.4-groups-levels-contract.md 6, 7): search, Group, Level and Kaun of the Customers page. */
export interface CustomerFilterValues {
  /** An id, `none`, or '' for all. */
  group: string;
  level: string;
  /** CREDIT = "Udhaar wale", the present `credit_allowed=true`. */
  who: '' | CustomerWho | 'CREDIT';
}
export const NO_CUSTOMER_FILTERS: CustomerFilterValues = { group: '', level: '', who: '' };

const WHO_OPTIONS: { value: CustomerFilterValues['who']; label: string }[] = [
  { value: '', label: 'Sab customers' },
  { value: 'NOT_SEEN_30', label: '30 din se nahi aaye' },
  { value: 'NEW_THIS_MONTH', label: 'Naye is mahine' },
  { value: 'CREDIT', label: 'Udhaar wale' },
];

/** "Aaj", "Kal", "18 Dec", "2 Nov 2025"; "—" without an order. */
export function lastOrderText(iso: string | null | undefined): string {
  if (!iso) return '—';
  const day = karachiDayKey(iso);
  const today = karachiToday();
  if (day === today) return 'Aaj';
  if (day === addDays(today, -1)) return 'Kal';
  return day.slice(0, 4) === today.slice(0, 4) ? dayMonth(iso) : formatDate(iso);
}

export function CustomerFilters({
  search,
  onSearch,
  values,
  onChange,
  labels,
  error,
}: {
  search: string;
  onSearch: (text: string) => void;
  values: CustomerFilterValues;
  onChange: (values: CustomerFilterValues) => void;
  labels: CustomerLabels;
  error: string | null;
}) {
  const choices = (all: string, none: string, rows: { id: string; name: string }[]) => [
    { value: '', label: all },
    ...rows.map(row => ({ value: row.id, label: row.name })),
    { value: 'none', label: none },
  ];
  // Everything back on "all" is the same as never filtered.
  const set = (change: Partial<CustomerFilterValues>) => {
    const next = { ...values, ...change };
    onChange(next.group || next.level || next.who ? next : NO_CUSTOMER_FILTERS);
  };
  return (
    <div className="flex flex-wrap items-end gap-2.5 p-3">
      <SearchField label="Talash" value={search} onChange={event => onSearch(event.target.value)} onClear={() => onSearch('')} placeholder="Naam ya phone" className="min-w-0 flex-[1_1_200px]" />
      <Select label="Group" value={values.group} options={choices('Sab groups', 'Baghair group', labels.groups)} onChange={event => set({ group: event.target.value })} />
      <Select label="Level" value={values.level} options={choices('Sab levels', 'Baghair level', labels.levels)} onChange={event => set({ level: event.target.value })} />
      <Select label="Kaun" value={values.who} options={WHO_OPTIONS} onChange={event => set({ who: event.target.value as CustomerFilterValues['who'] })} />
      {error ? (
        <p role="status" className="basis-full text-[13px] text-warning-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
