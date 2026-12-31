/**
 * CSV files for staff downloads (moved from pos/domain/report-csv.ts by Mahir
 * 5.5, docs/engineering/mahir-5.5-wastage-contract.md 4; POS-5 Security
 * review M-2, MINOR-6): one function for every cell, shared by POS and
 * Inventory exports.
 * 1. A text cell whose first visible character (after any LRM, RLM, ZWNJ, ZWJ)
 *    is = + - @ TAB CR or the full-width ＝ ＋ － ＠ gets a leading ' (no
 *    spreadsheet runs it as a formula). So that csvTextValue reads every cell
 *    back exactly (Mahir 3.7 review), a cell that already starts with ' (any
 *    number, marks between) followed by such a character also gets one more '.
 * 2. A field with , " CR or LF is quoted, inner quotes doubled (RFC 4180);
 *    rule 1 first, then rule 2.
 * 3. Money and number cells are plain numbers, never prefixed or quoted.
 * A file is UTF-8 with BOM, comma, CRLF, a header row (csvFile).
 */
const TRIGGERS = ['=', '+', '-', '@', '\t', '\r', '＝', '＋', '－', '＠'];
/**
 * Invisible marks a cell may start with (LRM, RLM, ZWNJ, ZWJ): rule 1 looks at the first VISIBLE character (21.7),
 * also past any ' already there.
 */
const GUARD_LEAD = /^[\u200e\u200f\u200c\u200d']*/u;
/** Rule 1 applies: the first character after any marks and ' is a trigger. */
const needsGuard = (value: string) => {
  const first = value.replace(GUARD_LEAD, '')[0];
  return first !== undefined && TRIGGERS.includes(first);
};

export type Cell = { text: string | null } | { number: string | number | null };
export const text = (value: string | null | undefined): Cell => ({ text: value ?? null });
export const num = (value: string | number | null | undefined): Cell => ({ number: value ?? null });

/** One cell as CSV (rules 1 – 3). */
export function csvCell(cell: Cell): string {
  if ('number' in cell) {
    if (cell.number === null) return '';
    const value = String(cell.number);
    if (!/^-?[0-9]+(\.[0-9]+)?$/.test(value)) throw new Error(`Not a number cell: ${value}`);
    return value;
  }
  if (cell.text === null) return '';
  let value = cell.text;
  if (needsGuard(value)) value = `'${value}`;
  if (/[",\r\n]/.test(value)) value = `"${value.replaceAll('"', '""')}"`;
  return value;
}

export const csvRow = (cells: Cell[]) => cells.map(csvCell).join(',');

/**
 * A moment as "2026-12-21 01:00:00" in Karachi time (Asia/Karachi), the time the staff go by; the ISO instant would
 * read as the UTC day in Excel. Moved here from the 6.x stock report export (Mahir 4.7) so every export shares it.
 */
export const karachiDateTime = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Karachi' });
/** That moment as a cell; empty when there is none. */
export const moment = (iso: string | null | undefined) => text(iso ? karachiDateTime(iso) : null);

/** A moment as a cell in Karachi time; empty when there is none. */
export const moment = (iso: string | null | undefined): Cell => text(iso ? karachiDateTime(iso) : null);

/** At most this many rows in one exported file (Mahir 2.3 order export; 5.5 wastage export): narrow the filters for more. */
export const CSV_EXPORT_MAX_ROWS = 5000;

/** A whole file: BOM, the header row, one row per entry, CRLF line ends (the last line too). */
export function csvFile(columns: readonly string[], rows: readonly Cell[][]): string {
  return `\ufeff${[columns.join(','), ...rows.map(csvRow)].join('\r\n')}\r\n`;
}

/**
 * Rule 1 undone (Mahir 3.7 import reads exported files back): a text cell that starts with ' and, after it, matches
 * rule 1 (any further ' and LRM, RLM, ZWNJ, ZWJ, then a trigger character) loses that one '. Any other text is returned
 * unchanged. For every text v, csvTextValue(the cell csvCell wrote for v, unquoted) === v.
 */
export function csvTextValue(value: string): string {
  return value.startsWith("'") && needsGuard(value.slice(1)) ? value.slice(1) : value;
}
