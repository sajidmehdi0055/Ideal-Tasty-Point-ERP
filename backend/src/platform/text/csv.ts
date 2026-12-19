/**
 * CSV files for staff downloads (moved from pos/domain/report-csv.ts by Mahir
 * 5.5, docs/engineering/mahir-5.5-wastage-contract.md 4; POS-5 Security
 * review M-2, MINOR-6): one function for every cell, shared by POS and
 * Inventory exports.
 * 1. A text cell whose first visible character (after any LRM, RLM, ZWNJ, ZWJ)
 *    is = + - @ TAB CR or the full-width ＝ ＋ － ＠ gets a leading ' (no
 *    spreadsheet runs it as a formula).
 * 2. A field with , " CR or LF is quoted, inner quotes doubled (RFC 4180);
 *    rule 1 first, then rule 2.
 * 3. Money and number cells are plain numbers, never prefixed or quoted.
 * A file is UTF-8 with BOM, comma, CRLF, a header row (csvFile).
 */
const TRIGGERS = ['=', '+', '-', '@', '\t', '\r', '＝', '＋', '－', '＠'];
/** Invisible marks a cell may start with (LRM, RLM, ZWNJ, ZWJ): rule 1 looks at the first VISIBLE character (21.7). */
const INVISIBLE_LEAD = /^[\u200e\u200f\u200c\u200d]*/u;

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
  const first = value.replace(INVISIBLE_LEAD, '')[0];
  if (first !== undefined && TRIGGERS.includes(first)) value = `'${value}`;
  if (/[",\r\n]/.test(value)) value = `"${value.replaceAll('"', '""')}"`;
  return value;
}

export const csvRow = (cells: Cell[]) => cells.map(csvCell).join(',');

/** At most this many rows in one exported file (Mahir 2.3 order export; 5.5 wastage export): narrow the filters for more. */
export const CSV_EXPORT_MAX_ROWS = 5000;

/** A whole file: BOM, the header row, one row per entry, CRLF line ends (the last line too). */
export function csvFile(columns: readonly string[], rows: readonly Cell[][]): string {
  return `\ufeff${[columns.join(','), ...rows.map(csvRow)].join('\r\n')}\r\n`;
}

/**
 * Rule 1 undone (Mahir 3.7 import reads exported files back): a text cell that starts with the ' rule 1 added, followed
 * by a trigger character (after any LRM, RLM, ZWNJ, ZWJ), loses that one '. Any other text is returned unchanged.
 */
export function csvTextValue(value: string): string {
  if (!value.startsWith("'")) return value;
  const first = value.slice(1).replace(INVISIBLE_LEAD, '')[0];
  return first !== undefined && TRIGGERS.includes(first) ? value.slice(1) : value;
}
