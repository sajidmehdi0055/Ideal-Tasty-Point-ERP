import { karachiToday } from '../../../lib/format';
import { ApiError } from '../../../lib/api-client';
import { dayMonth } from '../reports/sales-format';
import { describePosError } from '../messages';
import { lastOrderText } from './CustomerFilters';
import type { FollowUpAnswer, FollowUpKind, FollowUpAction } from '../types';

/** CRM-3 (docs/engineering/crm-3-follow-up-calls-contract.md 2, 5): the words of the follow-up calls. */
export const FOLLOW_UP_PATH = '/pos/follow-up-calls';
export const FOLLOW_UP_DAYS_AHEAD = 365;
export const FOLLOW_UP_MAX_CUSTOMERS = 100;

export const KIND_TEXT: Record<FollowUpKind, string> = {
  WIN_BACK: 'Wapas bulana', THANK_YOU: 'Shukriya', SPECIAL_DAY: 'Salgirah ya khaas din', OTHER: 'Doosri',
};
export const KIND_OPTIONS = [
  { value: 'WIN_BACK', label: 'Wapas bulana' },
  { value: 'THANK_YOU', label: 'Shukriya (pehla order)' },
  { value: 'SPECIAL_DAY', label: 'Salgirah ya khaas din' },
  { value: 'OTHER', label: 'Doosri' },
];
export const ANSWER_TEXT: Record<FollowUpAnswer, { label: string; tone: 'success' | 'warning' | 'neutral' | 'danger' }> = {
  WILL_ORDER: { label: 'Baat hui, order karega', tone: 'success' },
  NOT_NOW: { label: 'Baat hui, abhi nahi', tone: 'warning' },
  NO_ANSWER: { label: 'Phone nahi uthaya', tone: 'neutral' },
  WRONG_NUMBER: { label: 'Number ghalat ya band', tone: 'neutral' },
  COMPLAINED: { label: 'Shikayat ki', tone: 'danger' },
  NO_CONTACT: { label: 'Rabta na karne ko kaha', tone: 'danger' },
};
export const ANSWERS = Object.keys(ANSWER_TEXT) as FollowUpAnswer[];
/** A step that is not an answer. */
export const ACTION_TEXT: Record<Exclude<FollowUpAction, 'ANSWERED'>, string> = {
  MADE: 'Call bani', CHANGED: 'Badli gayi', CANCELLED: 'Cancel hui', STOPPED: 'Band hui: rabta na karein',
};

/** A calendar day as "Aaj" or "24 Oct". */
export const dayText = (day: string) => (day === karachiToday() ? 'Aaj' : dayMonth(`${day}T07:00:00.000Z`));

/** "aakhri order 24 Oct"; who never ordered says so. */
export const lastOrderWords = (iso: string | null) => (iso ? `aakhri order ${lastOrderText(iso)}` : 'abhi koi order nahi');

const TEXT: Record<string, string> = {
  FOLLOW_UP_CALL_NOT_FOUND: 'Yeh call nahi mili, ya ab kisi aur ke zimme hai.',
  FOLLOW_UP_CALL_CHANGED: 'Is call ko abhi kisi aur ne badal diya ya jawab likh diya. Isay band kar ke dobara kholein.',
  FOLLOW_UP_CALL_CLOSED: 'Yeh call khatam ho chuki hai. Zaroorat ho to nayi call banayein.',
  FOLLOW_UP_DATE_INVALID: `Tareekh aaj se ${FOLLOW_UP_DAYS_AHEAD} din tak ki honi chahiye.`,
  FOLLOW_UP_PERSON_INVALID: 'Yeh shakhs calls nahi kar sakta; doosra chunein.',
  CUSTOMERS_NOT_CALLABLE: 'Is customer ki call nahi ban sakti.',
};
export function describeFollowUpError(error: unknown): string {
  return (error instanceof ApiError && TEXT[error.code]) || describePosError(error);
}
export const BLOCKED_TEXT = { OPEN_CALL: 'call pehle se baqi hai', NO_CONTACT: 'rabta na karein', INACTIVE: 'band hai' } as const;
