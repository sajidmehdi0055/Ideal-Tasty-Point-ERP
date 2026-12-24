import { ApiError } from '../../../lib/api-client';
import { codeSuffix, describeStockError } from '../format';

/**
 * Plain messages for the count errors of docs/engineering/stock-count-contract.md.
 * Messages never contain quantities: a counter must not learn book balances (OQ-6).
 */
/** Mahir 4.7 (contract 5): the new answers, in the screens' words. */
const CLOSING_TEXT: Record<string, string> = {
  COUNT_DATE_NOT_ALLOWED: 'Yeh din nahi chal sakta: "Roz ki" ginti aaj ki, ya dopahar 12 baje tak kal ki; "Achanak" ginti sirf aaj ki.',
  DAILY_LIST_EMPTY: 'Is location ki roz ginne wali list khali hai. Pehle list banayein, ya "Saare items" chunein.',
  COUNT_REASON_REQUIRED: 'Har farq wali line par wajah chunein, phir Post karein.',
  COUNT_REASON_DIRECTION: 'Wajah line ke farq se nahi milti: "Kam" wajah sirf kam nikli line par, "Zyada" sirf zyada nikli line par.',
  COUNT_REASON_NOTE_REQUIRED: 'Is wajah par note lazmi hai.',
  COUNT_REASON_CLOSED: 'Yeh wajah band ho chuki hai. Doosri wajah chunein.',
  COUNT_REASON_NO_DIFFERENCE: 'Is line mein farq nahi; wajah ki zaroorat nahi.',
  UNKNOWN_COUNT_LINE: 'Yeh line is ginti mein nahi. Safha dobara kholein.',
  COUNT_REASON_NAME_TAKEN: 'Is naam ki wajah pehle se hai. Doosra naam likhein.',
  COUNT_REASON_IN_USE: 'Yeh wajah istemal ho chuki hai: naam, taraf aur note ka qaida ab nahi badal sakta. Band karein aur nayi wajah banayein.',
  COUNT_REASON_OTHER_FIXED: '"Doosri wajah" badli ya band nahi ho sakti.',
  COUNT_LIST_OWNER_MANAGER_ONLY: 'Roz ginne wali list sirf Owner ya Manager badal sakte hain.',
  COUNT_NOT_YOUR_KITCHEN: 'Yeh location aap ki kitchen ya us ka freezer nahi.',
  RANGE_TOO_LONG: 'Zyada se zyada 31 din chunein.',
  COUNT_REASON_NOT_FOUND: 'Yeh wajah ab nahi mili (shayad kisi ne badal di). Safha dobara kholein aur wajah phir chunein.',
  COUNT_EXPORT_TOO_LARGE: 'File bohat bari ban rahi hai. Din ya filter laga kar dobara CSV lein.',
};

/** A value the server put in the error body, beside the code or under `details`. */
export function errorDetail(error: unknown, key: string): unknown {
  const body = error instanceof ApiError ? error.details : undefined;
  const nested = body?.details as Record<string, unknown> | undefined;
  return nested?.[key] ?? body?.[key];
}

/** The item names of `lines` in a refusal body (COUNT_ADJUSTMENT_NEGATIVE, PENDING_TRANSFERS_TO_LOCATION). */
function lineNames(error: unknown): string {
  const lines = errorDetail(error, 'lines');
  if (!Array.isArray(lines)) return '';
  return [...new Set(lines.map(entry => (entry as { item_name?: unknown }).item_name).filter((name): name is string => typeof name === 'string'))].join(', ');
}

export function describeCountError(error: unknown): string {
  if (!(error instanceof ApiError)) return describeStockError(error);
  const closing = CLOSING_TEXT[error.code];
  if (closing) return `${closing} ${codeSuffix(error)}`;
  switch (error.code) {
    case 'COUNT_ADJUSTMENT_NEGATIVE': {
      const names = lineNames(error);
      return `Post se stock minus mein chala jata${names ? `: ${names}` : ''}. Yeh ${names.includes(',') ? 'lines' : 'line'} "Dobara ginein" kar ke ginti wapas bhejein. ${codeSuffix(error)}`;
    }
    case 'PENDING_TRANSFERS_TO_LOCATION': {
      const names = lineNames(error);
      return `Is location ke liye transfer abhi raaste mein hai${names ? ` (${names})` : ''}. Pehle receive karein, phir Post karein. ${codeSuffix(error)}`;
    }
    case 'DAILY_COUNT_EXISTS': {
      const number = errorDetail(error, 'count_number');
      return `Is location ki is din ki "Roz ki" ginti pehle se hai${typeof number === 'string' ? ` (${number})` : ''}. Usi ko kholein, ya "Achanak" ginti karein. ${codeSuffix(error)}`;
    }
    case 'COUNT_NOT_FOUND':
      return `This count does not exist for your branch. ${codeSuffix(error)}`;
    case 'COUNT_STATUS_CONFLICT':
      return `${error.message}. Someone else changed this count — it has been reloaded. ${codeSuffix(error)}`;
    case 'COUNT_CHANGED':
      return `The count was sent back and counted again after you opened it. Review the new figures, then finalise. ${codeSuffix(error)}`;
    case 'COUNT_INCOMPLETE':
      return `Every line needs a counted quantity (0 is allowed) before the count can be submitted. ${codeSuffix(error)}`;
    case 'NO_ITEMS_TO_COUNT':
      return `No active item has a stock record at this location yet, so there is nothing to count. ${codeSuffix(error)}`;
    case 'NO_STOCK_RECORD':
      return `${error.message}. ${codeSuffix(error)}`;
    case 'ITEM_ALREADY_IN_COUNT':
    case 'ITEM_INACTIVE':
    case 'LOCATION_INACTIVE':
    case 'COUNT_ALREADY_OPEN':
    case 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY': // Q-046: names the items, not a missing permission
      return `${error.message}. ${codeSuffix(error)}`;
    case 'RECOUNT_LINES_REQUIRED':
      return `Tick at least one line to count again. ${codeSuffix(error)}`;
    case 'VALIDATION_ERROR':
      return error.issues?.[0] ? `${error.issues[0].message}. ${codeSuffix(error)}` : describeStockError(error);
    default:
      return describeStockError(error);
  }
}
