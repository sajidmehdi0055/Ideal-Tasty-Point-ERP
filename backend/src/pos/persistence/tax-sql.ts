import type { TaxRatesSetting, TaxSetting } from '../domain/pay-types.js';

/** The tax columns of the setting, and of a hand-over, which keeps them as they were when it was made. */
export interface TaxColumns { tax_mode: TaxSetting['mode'] | null; tax_rate: string | null; tax_label: string | null; digital_tax_rate: string | null }
export const taxRatesOf = (row: TaxColumns): TaxRatesSetting | null =>
  (row.tax_mode ? { mode: row.tax_mode, rate: row.tax_rate!, digital_rate: row.digital_tax_rate ?? row.tax_rate!, label: row.tax_label! } : null);

/**
 * Mahir 11.3: the tax of a stored bill (`refund` = 'IS NULL') or of a refund (`refund` = '= r.id') per rate, from the view
 * pos_tax_line; a refund's amounts as positive figures, a rate it gave nothing back of left out.
 */
export const taxLinesSql = (bill: string, refund: string) => `COALESCE((SELECT jsonb_agg(jsonb_build_object('tax_group', tl.tax_group, 'rate', tl.tax_rate::text,
    'base', abs(tl.amount - tl.tax_amount)::text, 'amount', abs(tl.tax_amount)::text) ORDER BY tl.tax_group)
  FROM pos_tax_line tl WHERE tl.bill_id = ${bill} AND tl.refund_id ${refund} AND (tl.refund_id IS NULL OR tl.amount <> 0)), '[]'::jsonb)`;
