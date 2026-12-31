import type { Money } from '../types';
import { fromPaisa, paisaOf } from '../money';
import { amount, isNegative, isZero } from './sales-format';
import type { CashParts, PaymentRow, ZReport } from './sales-types';

/** Mahir 8.1: the names and lines the Z-report's screen, A4 page and 80 mm slip share. */
export const KIND_NAMES: Record<Exclude<PaymentRow['kind'], 'METHOD'>, string> = {
  WITH_RIDER: 'Rider ke paas, abhi nahi mila',
  DUE: 'Due orders mein, abhi nahi mila',
  WRITTEN_OFF: 'Rider write-off, paisa nahi mila',
  CANCELLED_LATER: 'Din band hone ke baad cancel',
  EARLIER_ORDERS: 'Pehle ke dinon ke orders ka paisa',
  // Mahir 11.3: handed over at the cash total, received digitally on a later day.
  TAX_DIFFERENCE: 'Tax ka farq (rider ya Due, digital payment)',
};
export function paymentName(row: PaymentRow): string {
  if (row.kind !== 'METHOD') return KIND_NAMES[row.kind];
  return row.method_kind === 'CREDIT' ? 'Udhaar' : row.name ?? '';
}
export const departmentName = (row: ZReport['departments'][number]) => row.name ?? 'Deals';

/** "Rs 100 kam", "Rs 50 zyada", "Rs 0"; "—" while nothing is counted. */
export function cashDifferenceText(value: Money | null): string {
  if (value === null) return '—';
  if (isZero(value)) return 'Rs 0';
  return isNegative(value) ? `Rs ${amount(value).slice(1)} kam` : `Rs ${amount(value)} zyada`;
}

/** The drawer parts a restaurant day does not always have: shown only when there is something in them. */
export const EXTRA_IN = [
  { key: 'other_in', label: 'Aur cash aaya' },
  { key: 'rider_change_back', label: 'Rider se khulla wapas' },
  { key: 'rider_debt', label: 'Rider ka purana baqaya' },
] as const satisfies readonly { key: keyof CashParts; label: string }[];
export const EXTRA_OUT = [
  { key: 'other_out', label: 'Aur cash gaya' },
  { key: 'rider_change_out', label: 'Rider ko khulla' },
] as const satisfies readonly { key: keyof CashParts; label: string }[];

export interface CashLine {
  key: string;
  label: string;
  value: Money | null;
  strong?: boolean;
}
/** The drawer from the opening cash to the counted cash; every part of the expected cash is a line. */
export function cashLines(cash: ZReport['cash'], heads = true): CashLine[] {
  const expenses: CashLine[] =
    heads && cash.expenses_by_head.length > 0
      ? cash.expenses_by_head.map(head => ({ key: `head-${head.head_id}`, label: `− Kharcha: ${head.head_name}`, value: head.net }))
      : [{ key: 'expenses', label: '− Kharcha', value: cash.expenses }];
  return [
    { key: 'opening', label: 'Shuru ka cash', value: cash.opening },
    { key: 'cash_sales', label: '+ Cash sale', value: cash.cash_sales },
    { key: 'collections', label: '+ Udhaar wapas (cash)', value: cash.collections },
    ...EXTRA_IN.filter(part => !isZero(cash[part.key])).map(part => ({ key: part.key, label: `+ ${part.label}`, value: cash[part.key] })),
    { key: 'refunds', label: '− Refund (cash)', value: cash.refunds },
    ...expenses,
    { key: 'handover', label: '− Cash handover', value: cash.handover },
    ...EXTRA_OUT.filter(part => !isZero(cash[part.key])).map(part => ({ key: part.key, label: `− ${part.label}`, value: cash[part.key] })),
    { key: 'expected', label: '= Hona chahiye', value: cash.expected, strong: true },
    { key: 'counted', label: 'Gina gaya', value: cash.counted },
  ];
}

/** The tax that is inside the prices ("0.00" when it is added on top): the items hold it already, so it is not added again. */
export function taxInside({ total, not_paid }: Pick<ZReport, 'total' | 'not_paid'>): Money {
  const inside =
    paisaOf(total.items_sent) - paisaOf(total.cancelled) - paisaOf(total.discounts) + paisaOf(total.delivery_charges) + paisaOf(total.tax) - paisaOf(not_paid?.amount) - paisaOf(total.sale);
  return fromPaisa(inside > 0n && inside <= paisaOf(total.tax) ? inside : 0n);
}
