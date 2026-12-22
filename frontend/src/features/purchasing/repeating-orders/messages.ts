import type { BadgeTone } from '../../../design-system/components';
import { ApiError, codeSuffix } from '../../../lib/api-client';
import { describeStockError } from '../../stock/format';
import { amountText } from '../supplier-ledger/messages';
import { parseQuantity, toDecimalString } from '../../stock/quantity';
import { packText } from '../price-list/messages';
import type { DraftState, RateSource, RepeatDraft, RepeatPack, RepeatToday, SkipReason } from './types';

/* Texts of Mahir 4.4 Part C (owner-approved picture docs/design/mahir-4.4/Repeat.dc.html; contract 2 and 5). */

/** ISO weekday 1 … 7 → the picture's day chips. */
export const DAY_LABELS: Record<number, string> = { 1: 'Pir', 2: 'Mangal', 3: 'Budh', 4: 'Jumerat', 5: 'Juma', 6: 'Hafta', 7: 'Itwar' };
export const WEEK = [1, 2, 3, 4, 5, 6, 7] as const;

export const daysText = (days: readonly number[]) => (days.length === 7 ? 'Har din' : days.map(day => DAY_LABELS[day] ?? String(day)).join(', '));

/** "40.000000" → "40" (a decimal string the server gave). */
export function plain(value: string): string {
  const parsed = parseQuantity(value);
  return parsed === null ? value : toDecimalString(parsed);
}

/** The server's estimate, or "–" when no line has a rate. */
export const estimateText = (estimate: string | null) => (estimate === null ? '–' : amountText(estimate));

/** "Generic · kg", "Dalda · ltr tin × 16". */
export function repeatPackLabel(pack: RepeatPack): string {
  const text = packText(pack);
  return `${text.brand} · ${text.main}`;
}

/** Today's state of a running order (contract 4 `Today`, D-5). */
export function todayChip(today: RepeatToday, stopped: boolean): { label: string; tone: BadgeTone } {
  if (stopped) return { label: 'Band', tone: 'neutral' };
  switch (today.state) {
    case 'OPEN':
      return { label: 'Aaj kacha order bana', tone: 'info' };
    case 'CONFIRMED':
      return { label: 'Aaj PO ban gaya', tone: 'success' };
    case 'SKIPPED':
      return { label: 'Is dafa nahi', tone: 'neutral' };
    case 'LAPSED':
      return { label: 'Reh gaya', tone: 'neutral' };
    case 'BLOCKED':
      return today.block_reason === 'SUPPLIER_INACTIVE' ? { label: 'Supplier band hai', tone: 'warning' } : { label: 'Koi item chalu nahi', tone: 'warning' };
    default:
      return { label: 'Aaj din nahi', tone: 'neutral' };
  }
}

export const DRAFT_STATE: Record<DraftState, { label: string; tone: BadgeTone }> = {
  OPEN: { label: 'Faisla baqi', tone: 'info' },
  CONFIRMED: { label: 'PO ban gaya', tone: 'success' },
  SKIPPED: { label: 'Is dafa nahi', tone: 'neutral' },
  LAPSED: { label: 'Reh gaya', tone: 'neutral' },
};

/** D-4: where a draft line's rate came from. */
export const RATE_SOURCE: Record<RateSource, string | null> = { AGREED: 'Price list', TYPED: 'Repeating order', NONE: null };

/** D-5: why a draft line is greyed and not put on the PO. */
export const SKIP_REASON: Record<SkipReason, string> = {
  ITEM_INACTIVE: 'Item band hai, is liye PO mein nahi dala.',
  PACK_INACTIVE: 'Pack band hai, is liye PO mein nahi dala.',
};

/** Banner of the page and of the Purchase Orders page. */
export const openDraftsText = (open: number) => (open === 1 ? 'Aaj 1 kacha order bana hai.' : `Aaj ${open} kache order bane hain.`);

/** "Kacha order: Karachi Poultry · 22 Dec 2026", over the prefilled PO dialog. */
export const draftSourceLabel = (draft: Pick<RepeatDraft, 'supplier'>, date: string) => `Repeating order ka kacha order: ${draft.supplier.name} · ${date}`;

const CODES: Record<string, string> = {
  SUPPLIER_NOT_FOUND: 'Yeh supplier is branch mein nahi mila.',
  SUPPLIER_INACTIVE: 'Yeh supplier band hai. Band supplier ka repeating order nahi banta.',
  REPEAT_ORDER_EXISTS: 'Is supplier ka repeating order pehle se chal raha hai. List mein us ko badlein.',
  REPEAT_ORDER_NOT_FOUND: 'Yeh repeating order is branch mein nahi mila.',
  REPEAT_ORDER_CHANGED: 'Is dauran kisi ne yeh repeating order badal diya. Naya record dekh kar dobara save karein.',
  REPEAT_ORDER_STOPPED: 'Yeh repeating order band ho chuka hai. Dobara chalane ke liye naya banayein.',
  PACK_VARIANT_NOT_FOUND: 'Ek pack is branch mein nahi mila.',
  PACK_INACTIVE: 'Ek pack band hai. Us line ko hata dein ya chalu pack chunein.',
  REPEAT_DRAFT_NOT_FOUND: 'Yeh kacha order is branch mein nahi mila.',
  REPEAT_DRAFT_DECIDED: 'Is kache order ka faisla pehle ho chuka hai.',
  REPEAT_DRAFT_NOT_OPEN: 'Yeh kacha order ab khula nahi (sirf aaj ka kacha order confirm ya chhoda ja sakta hai).',
  REPEAT_DRAFT_SUPPLIER_MISMATCH: 'PO ka supplier kache order wala hi hona chahiye.',
  IDEMPOTENCY_CONFLICT: 'Yeh form pehle hi doosri tafseel ke saath save ho chuka hai. Form band karein aur list dekh kar dobara likhein.',
};

export function describeRepeatError(error: unknown): string {
  if (error instanceof ApiError) {
    const text = CODES[error.code];
    if (text) return `${text} ${codeSuffix(error)}`;
  }
  return describeStockError(error);
}

export const isRepeatCode = (error: unknown, code: string): error is ApiError => error instanceof ApiError && error.code === code;
