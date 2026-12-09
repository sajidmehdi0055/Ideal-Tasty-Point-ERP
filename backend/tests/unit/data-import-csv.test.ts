import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors.js';
import {
  MAX_COLUMNS, MAX_DATA_ROWS, MAX_FILE_BYTES, assertCsvText, csvRecords, decodeUtf8, parseCsv, readCsvTable,
} from '../../src/data-import/domain/csv.js';
import { KIND_COLUMNS } from '../../src/data-import/domain/kinds.js';

const fields = (text: string) => parseCsv(text).map(record => record.fields);

function appError(work: () => unknown): AppError {
  try {
    work();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

describe('parseCsv (RFC 4180)', () => {
  it('splits simple records on LF and CRLF, with or without a final line break', () => {
    expect(fields('a,b\n1,2\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(fields('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(fields('a,b\r\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(fields('a,b\n1,2\r\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']]);
  });

  it('treats a lone CR as a line break (old Mac files)', () => {
    expect(fields('a,b\r1,2\r')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('keeps empty fields, including leading and trailing ones', () => {
    expect(fields(',a,,b,\n')).toEqual([['', 'a', '', 'b', '']]);
    expect(fields('a,b\n,\n')).toEqual([['a', 'b'], ['', '']]);
  });

  it('reads quoted fields with commas, escaped quotes, CRLF and LF inside', () => {
    const text = 'name,note\r\n"Rice, Sella","He said ""fresh"""\r\n"two\r\nlines","line1\nline2"\r\n';
    expect(fields(text)).toEqual([
      ['name', 'note'],
      ['Rice, Sella', 'He said "fresh"'],
      ['two\r\nlines', 'line1\nline2'],
    ]);
  });

  it('reads an empty quoted field and a field that is only an escaped quote', () => {
    expect(fields('"",""""\n')).toEqual([['', '"']]);
  });

  it('removes a leading UTF-8 byte order mark only', () => {
    expect(fields('\uFEFFname\nx\n')).toEqual([['name'], ['x']]);
    expect(fields('\uFEFF"name"\n')).toEqual([['name']]);
    expect(fields('a,\uFEFFb\n')).toEqual([['a', '\uFEFFb']]);
  });

  it('numbers records and the line where each starts, counting line breaks inside quotes', () => {
    const records = parseCsv('h\n"a\nb"\nc\n\nd');
    expect(records.map(r => [r.record, r.line, r.fields])).toEqual([
      [1, 1, ['h']], [2, 2, ['a\nb']], [3, 4, ['c']], [4, 5, ['']], [5, 6, ['d']],
    ]);
  });

  it('keeps Urdu text, combining marks and emoji exactly', () => {
    const urdu = 'ہرا دھنیا';
    const withMarks = 'مُرغی';
    expect(fields(`name,brand\n${urdu},"مہک مصالحہ, خاص"\n${withMarks},🍗\n`)).toEqual([
      ['name', 'brand'], [urdu, 'مہک مصالحہ, خاص'], [withMarks, '🍗'],
    ]);
  });

  it('returns no records for empty input', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\uFEFF')).toEqual([]);
  });

  it.each([
    ['an unterminated quote', 'a\n"open,1\n2', 2],
    ['text after a closing quote', 'a\n"x"y\n', 2],
    ['a quote inside an unquoted field', 'a\nab"c\n', 2],
    ['a space before an opening quote', 'a,b\n1, "x"\n', 2],
  ])('refuses %s with IMPORT_CSV_MALFORMED and the line', (_what, text, line) => {
    const error = appError(() => parseCsv(text));
    expect(error.status).toBe(400);
    expect(error.code).toBe('IMPORT_CSV_MALFORMED');
    expect(error.details).toEqual({ line });
  });
});

describe('UTF-8 and size checks', () => {
  it('decodes valid UTF-8 (Urdu) and keeps the byte order mark for hashing', () => {
    const bytes = new TextEncoder().encode('\uFEFFname\nپودینہ\n');
    expect(decodeUtf8(bytes)).toBe('\uFEFFname\nپودینہ\n');
  });

  it.each([
    ['Windows-1252 é', Uint8Array.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x63, 0x61, 0x66, 0xe9, 0x0a])],
    ['a truncated multi-byte sequence', Uint8Array.from([0x61, 0xd9])],
    ['an overlong encoding', Uint8Array.from([0xc0, 0xaf])],
    ['UTF-16 LE text', Uint8Array.from([0xff, 0xfe, 0x61, 0x00])],
  ])('refuses %s as IMPORT_NOT_UTF8', (_what, bytes) => {
    expect(appError(() => decodeUtf8(bytes)).code).toBe('IMPORT_NOT_UTF8');
  });

  it('refuses text with a replacement character or a lone surrogate (a browser read a non-UTF-8 file)', () => {
    expect(appError(() => assertCsvText('name\ncaf\uFFFD\n')).code).toBe('IMPORT_NOT_UTF8');
    expect(appError(() => assertCsvText('name\n\uD800x\n')).code).toBe('IMPORT_NOT_UTF8');
    expect(appError(() => assertCsvText('name\nx\uDC00\n')).code).toBe('IMPORT_NOT_UTF8');
    expect(() => assertCsvText('name\n😀\n')).not.toThrow();
  });

  it('accepts exactly 5 MB and refuses one byte more (counted as UTF-8 bytes)', () => {
    expect(() => assertCsvText('a'.repeat(MAX_FILE_BYTES))).not.toThrow();
    const error = appError(() => assertCsvText('a'.repeat(MAX_FILE_BYTES + 1)));
    expect([error.status, error.code]).toEqual([413, 'IMPORT_FILE_TOO_LARGE']);
    // Urdu letters are 2 bytes each in UTF-8.
    expect(appError(() => assertCsvText('ک'.repeat(MAX_FILE_BYTES / 2 + 1))).code).toBe('IMPORT_FILE_TOO_LARGE');
  });
});

describe('readCsvTable (template columns)', () => {
  const units = KIND_COLUMNS.units;
  const suppliers = KIND_COLUMNS.suppliers;

  it('reads rows with trimmed values; header names are trimmed and case-insensitive', () => {
    const table = readCsvTable(' Name , UNIT_TYPE\n  kg , weight \n', units);
    expect(table.columns).toEqual(['name', 'unit_type']);
    expect(table.rows).toEqual([{ row: 2, values: { name: 'kg', unit_type: 'weight' } }]);
  });

  it('allows an optional column to be left out, and columns in any order', () => {
    const table = readCsvTable('type,name\nCASH,Al Noor\n', suppliers);
    expect(table.rows[0]!.values).toEqual({ type: 'CASH', name: 'Al Noor' });
  });

  it('skips blank rows but keeps spreadsheet row numbers', () => {
    const table = readCsvTable('name,unit_type\n\nKG,WEIGHT\n,\n  ,  \nML,VOLUME\n', units);
    expect(table.rows.map(r => r.row)).toEqual([3, 6]);
  });

  it('marks a row with too few or too many values', () => {
    const table = readCsvTable('name,unit_type\nKG\nML,VOLUME,extra\n', units);
    expect(table.rows[0]!.shapeError).toMatch(/1 values but the header has 2/);
    expect(table.rows[0]!.values).toEqual({ name: 'KG', unit_type: '' });
    expect(table.rows[1]!.shapeError).toMatch(/3 values/);
  });

  it.each([
    ['', 'IMPORT_EMPTY_FILE'],
    ['\n\n', 'IMPORT_EMPTY_FILE'],
    ['name,unit_type\n', 'IMPORT_NO_ROWS'],
    ['name,unit_type\n,\n', 'IMPORT_NO_ROWS'],
    ['name,unit_type,colour\nKG,WEIGHT,red\n', 'IMPORT_UNKNOWN_COLUMNS'],
    ['name,unit_type,\nKG,WEIGHT,\n', 'IMPORT_UNKNOWN_COLUMNS'],
    ['name\nKG\n', 'IMPORT_MISSING_COLUMNS'],
    ['name,unit_type,Name\nKG,WEIGHT,x\n', 'IMPORT_DUPLICATE_COLUMNS'],
  ])('refuses %j with %s', (text, code) => {
    const error = appError(() => readCsvTable(text, units));
    expect(error.status).toBe(400);
    expect(error.code).toBe(code);
  });

  it('names the unknown and missing columns', () => {
    expect(appError(() => readCsvTable('name,colour\nx,y\n', units)).details).toEqual({ columns: ['colour'] });
    expect(appError(() => readCsvTable('contact\nx\n', suppliers)).details).toEqual({ columns: ['name', 'type'] });
  });

  it('accepts 20 000 rows and refuses 20 001', () => {
    const header = 'name,unit_type\n';
    const body = (n: number) => Array.from({ length: n }, (_, i) => `U${i},COUNT`).join('\n');
    expect(readCsvTable(header + body(MAX_DATA_ROWS), units).rows).toHaveLength(MAX_DATA_ROWS);
    const error = appError(() => readCsvTable(header + body(MAX_DATA_ROWS + 1), units));
    expect([error.code, error.details]).toEqual(['IMPORT_TOO_MANY_ROWS', { max_rows: MAX_DATA_ROWS }]);
  });

  it('refuses more than 100 header columns before any per-column check', () => {
    const header = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`).join(',');
    expect(appError(() => readCsvTable(`${header(MAX_COLUMNS)}\nx\n`, units)).code).toBe('IMPORT_UNKNOWN_COLUMNS');
    const error = appError(() => readCsvTable(`${header(MAX_COLUMNS + 1)}\nx\n`, units));
    expect([error.status, error.code, error.details]).toEqual([400, 'IMPORT_TOO_MANY_COLUMNS', { max_columns: MAX_COLUMNS }]);
    expect(error.message).toMatch(/101 columns; an import file has at most 100/);
  });

  it('answers a very wide header (60 000 columns) quickly instead of comparing every pair', () => {
    // The old indexOf-based duplicate check took several seconds on this header.
    const text = `${Array.from({ length: 60_000 }, (_, i) => `c${i}`).join(',')}\nx\n`;
    const started = performance.now();
    expect(appError(() => readCsvTable(text, units)).code).toBe('IMPORT_TOO_MANY_COLUMNS');
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('still names each duplicate column once', () => {
    const error = appError(() => readCsvTable('name,unit_type,NAME, name ,unit_type\nx,y,z,w,v\n', units));
    expect([error.code, error.details]).toEqual(['IMPORT_DUPLICATE_COLUMNS', { columns: ['name', 'unit_type'] }]);
  });

  it('stops parsing at the first row over the limit (the rest of the file is never read)', () => {
    // 650 000 rows (5 MB) and then an unterminated quote: had the whole file been parsed first,
    // the answer would be IMPORT_CSV_MALFORMED, and it took over a second.
    const text = `name,unit_type\n${'U,COUNT\n'.repeat(650_000)}"open`;
    const started = performance.now();
    const error = appError(() => readCsvTable(text, units));
    expect([error.code, error.details]).toEqual(['IMPORT_TOO_MANY_ROWS', { max_rows: MAX_DATA_ROWS }]);
    expect(performance.now() - started).toBeLessThan(750);
  });

  it('passes over millions of blank lines quickly without keeping them', () => {
    // 5 000 000 blank lines: the old parser built a record for each and took several seconds.
    const text = `name,unit_type\nKG,WEIGHT\n${'\n'.repeat(5_000_000)}ML,VOLUME\n`;
    const started = performance.now();
    const table = readCsvTable(text, units);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(table.rows.map(r => [r.row, r.values.name])).toEqual([[2, 'KG'], [5_000_003, 'ML']]);
  });

  it('csvRecords can skip empty lines after the first record and keeps the numbering', () => {
    const records = [...csvRecords('\nh\n\n\r\n,\nx', { skipEmptyLinesAfterFirst: true })];
    expect(records.map(r => [r.record, r.line, r.fields])).toEqual([[1, 1, ['']], [2, 2, ['h']], [5, 5, ['', '']], [6, 6, ['x']]]);
  });

  it('checks size and encoding before parsing', () => {
    expect(appError(() => readCsvTable('name,unit_type\n\uFFFD,COUNT\n', units)).code).toBe('IMPORT_NOT_UTF8');
  });

  it('reads Urdu values and a BOM-prefixed header', () => {
    const table = readCsvTable('\uFEFFname\r\n"مہک مصالحہ"\r\nپودینہ\r\n', KIND_COLUMNS.brands);
    expect(table.rows.map(r => r.values.name)).toEqual(['مہک مصالحہ', 'پودینہ']);
  });
});
