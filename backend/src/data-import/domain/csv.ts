import { AppError } from '../../errors.js';

/** ADR-0017 D-01 limits. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_DATA_ROWS = 20_000;
/** No template has more than a handful of columns; a wider header is refused before any per-column work. */
export const MAX_COLUMNS = 100;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const notUtf8 = () => new AppError(400, 'IMPORT_NOT_UTF8', 'The file is not valid UTF-8 text. In Excel use "Save as" → "CSV UTF-8 (Comma delimited)".');

/**
 * Decodes file bytes strictly as UTF-8 (any invalid byte sequence is refused,
 * never replaced). A leading byte order mark is kept here and removed by
 * parseCsv, so the text hashes to the same SHA-256 as the file.
 */
export function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw notUtf8();
  }
}

/**
 * Checks CSV text received as a string (JSON body): at most 5 MB as UTF-8, and
 * no U+FFFD replacement character or lone surrogate, which is what a browser
 * produces when it reads a file that is not UTF-8.
 */
export function assertCsvText(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
    throw new AppError(413, 'IMPORT_FILE_TOO_LARGE', `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`, { max_bytes: MAX_FILE_BYTES });
  }
  if (text.includes('\uFFFD') || LONE_SURROGATE.test(text)) throw notUtf8();
}

export interface CsvRecord {
  /** 1-based record number in the file (the header is record 1), i.e. the spreadsheet row. */
  record: number;
  /** 1-based physical line where the record starts. */
  line: number;
  fields: string[];
}

const malformed = (line: number, message: string) =>
  new AppError(400, 'IMPORT_CSV_MALFORMED', `Line ${line}: ${message}`, { line });

/**
 * RFC 4180 parser: comma separator; fields may be quoted with "; a doubled ""
 * inside quotes is one "; commas, CR and LF inside quotes are data. Records end
 * with CRLF, LF or a lone CR. A leading UTF-8 byte order mark is removed. A
 * final line break does not start an empty record. Strict: a quote inside an
 * unquoted field, text after a closing quote, or an unterminated quote is an
 * IMPORT_CSV_MALFORMED error with the line number.
 */
export function parseCsv(input: string): CsvRecord[] {
  return [...csvRecords(input)];
}

/**
 * The parser behind parseCsv, one record at a time, so a caller can stop as
 * soon as it has seen enough (readCsvTable stops at the row limit) without
 * the rest of the file being parsed or held in memory. With
 * skipEmptyLinesAfterFirst, an empty line after the first record is counted
 * (record and line numbers stay right) but not returned.
 */
export function* csvRecords(input: string, options: { skipEmptyLinesAfterFirst?: boolean } = {}): Generator<CsvRecord, void, undefined> {
  const skipEmpty = options.skipEmptyLinesAfterFirst === true;
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  let recordCount = 0;
  let fields: string[] = [];
  let field = '';
  let line = 1;
  let recordLine = 1;
  let i = 0;
  const length = text.length;
  // True once anything (a character or a separator) belongs to the current record.
  let started = false;

  const endRecord = (): CsvRecord => {
    fields.push(field);
    recordCount += 1;
    const record = { record: recordCount, line: recordLine, fields };
    fields = [];
    field = '';
    started = false;
    return record;
  };

  while (i < length) {
    const char = text[i]!;
    // A quote can only open a field: once a field has text, a quote is an error below.
    if (char === '"' && field === '') {
      // Quoted field.
      const quoteLine = line;
      started = true;
      i += 1;
      let closed = false;
      while (i < length) {
        const inner = text[i]!;
        if (inner === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          closed = true;
          i += 1;
          break;
        }
        if (inner === '\r') {
          line += 1;
          if (text[i + 1] === '\n') { field += '\r\n'; i += 2; continue; }
        } else if (inner === '\n') {
          line += 1;
        }
        field += inner;
        i += 1;
      }
      if (!closed) throw malformed(quoteLine, 'a quoted value is not closed (missing ")');
      const next = text[i];
      if (next !== undefined && next !== ',' && next !== '\r' && next !== '\n') {
        throw malformed(line, 'unexpected text after a closing quote; a " inside a value must be written as ""');
      }
      continue;
    }
    if (char === ',') {
      fields.push(field);
      field = '';
      started = true;
      i += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (skipEmpty && recordCount > 0 && !started) recordCount += 1;
      else yield endRecord();
      i += char === '\r' && text[i + 1] === '\n' ? 2 : 1;
      line += 1;
      recordLine = line;
      continue;
    }
    if (char === '"') throw malformed(line, 'a " may only appear inside a quoted value');
    field += char;
    started = true;
    i += 1;
  }
  if (started || field !== '' || fields.length > 0) yield endRecord();
}

export interface ColumnDefinition {
  name: string;
  /** Required columns must be in the header and every row needs a value. */
  required: boolean;
}

export interface CsvRow {
  /** Spreadsheet row number (the header is row 1). */
  row: number;
  /** Trimmed values by column name; optional columns missing from the header are absent. */
  values: Record<string, string>;
  /** Set when the row does not have exactly one value per header column. */
  shapeError?: string;
}

export interface CsvTable {
  columns: string[];
  rows: CsvRow[];
}

/**
 * Parses an import file against its template columns: the header names (trimmed,
 * case-insensitive) must all be known, unique, and include every required
 * column; at most 100 columns. Rows whose values are all empty are ignored.
 * At most 20 000 rows: parsing stops at the first row over the limit.
 */
export function readCsvTable(text: string, definitions: readonly ColumnDefinition[]): CsvTable {
  assertCsvText(text);
  const records = csvRecords(text, { skipEmptyLinesAfterFirst: true });
  const header = records.next().value;
  if (!header || header.fields.every(value => value.trim() === '')) {
    throw new AppError(400, 'IMPORT_EMPTY_FILE', 'The file is empty; the first row must hold the column names');
  }
  if (header.fields.length > MAX_COLUMNS) {
    throw new AppError(400, 'IMPORT_TOO_MANY_COLUMNS',
      `The first row has ${header.fields.length} columns; an import file has at most ${MAX_COLUMNS}. Use the template's column names only`,
      { max_columns: MAX_COLUMNS });
  }
  const columns = header.fields.map(value => value.trim().toLowerCase());
  const known = new Set(definitions.map(d => d.name));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of columns) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  if (duplicates.size > 0) {
    throw new AppError(400, 'IMPORT_DUPLICATE_COLUMNS', `Columns appear more than once: ${[...duplicates].join(', ')}`, { columns: [...duplicates] });
  }
  const unknown = columns.filter(name => !known.has(name));
  if (unknown.length > 0) {
    throw new AppError(400, 'IMPORT_UNKNOWN_COLUMNS', `Unknown columns: ${unknown.map(name => name === '' ? '(empty)' : name).join(', ')}`, { columns: unknown });
  }
  const missing = definitions.filter(d => d.required && !seen.has(d.name)).map(d => d.name);
  if (missing.length > 0) {
    throw new AppError(400, 'IMPORT_MISSING_COLUMNS', `Missing columns: ${missing.join(', ')}`, { columns: missing });
  }

  const rows: CsvRow[] = [];
  for (const record of records) {
    if (record.fields.every(value => value.trim() === '')) continue;
    if (rows.length === MAX_DATA_ROWS) {
      throw new AppError(400, 'IMPORT_TOO_MANY_ROWS', `The file has more than ${MAX_DATA_ROWS} rows; split it into smaller files`, { max_rows: MAX_DATA_ROWS });
    }
    const values: Record<string, string> = {};
    columns.forEach((name, index) => { values[name] = (record.fields[index] ?? '').trim(); });
    const row: CsvRow = { row: record.record, values };
    if (record.fields.length !== columns.length) {
      row.shapeError = `The row has ${record.fields.length} values but the header has ${columns.length} columns`;
    }
    rows.push(row);
  }
  if (rows.length === 0) throw new AppError(400, 'IMPORT_NO_ROWS', 'The file has column names but no data rows');
  return { columns, rows };
}
