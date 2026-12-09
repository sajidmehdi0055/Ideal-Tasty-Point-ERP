import { ApiError, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';
import { MAX_IMPORT_FILE_BYTES, stepFor, type ImportKind } from './types';

export const SAVE_AS_CSV_HINT = 'In Excel use File → Save as → “CSV UTF-8 (Comma delimited)”.';

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Client check before anything is read or sent (contract: CSV text at most 5 MB). */
export function fileTooLargeMessage(bytes: number): string | undefined {
  if (bytes <= MAX_IMPORT_FILE_BYTES) return undefined;
  return `This file is ${formatFileSize(bytes)}. A file may be at most ${MAX_IMPORT_FILE_BYTES / 1024 / 1024} MB — split it into smaller files.`;
}

function detail(error: ApiError, name: string): unknown {
  return error.details?.[name];
}

function list(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join(', ') : '';
}

function common(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return SERVER_UNREACHABLE_MESSAGE;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403) return 'Only the Owner can import data.';
  return undefined;
}

/** Whole-file problems from `POST /api/admin/imports/preview` (contract "Errors (whole file)"), in plain words. */
export function describePreviewError(error: unknown, kind: ImportKind): string {
  const shared = common(error);
  if (shared !== undefined || !(error instanceof ApiError)) return shared ?? 'Something went wrong.';
  const label = stepFor(kind).label;
  switch (error.code) {
    case 'IMPORT_NOT_UTF8':
      return `This file is not saved as UTF-8. ${SAVE_AS_CSV_HINT} Then choose the file again.`;
    case 'IMPORT_FILE_TOO_LARGE':
    case 'INVALID_REQUEST':
      return 'The file is larger than 5 MB. Split it into smaller files.';
    case 'IMPORT_CSV_MALFORMED': {
      const line = detail(error, 'line');
      return `The quotes in this file are broken${typeof line === 'number' ? ` on line ${line}` : ''}. Save it again from Excel as CSV UTF-8, or fix the quotes on that line.`;
    }
    case 'IMPORT_EMPTY_FILE':
      return 'The file is empty. Start from the template: its first row holds the column names.';
    case 'IMPORT_TOO_MANY_COLUMNS':
      return `The first row has too many columns. Start from the ${label} template and keep only its columns.`;
    case 'IMPORT_DUPLICATE_COLUMNS':
      return `These columns appear twice: ${list(detail(error, 'columns'))}. Keep each column once.`;
    case 'IMPORT_UNKNOWN_COLUMNS':
      return `These columns are not in the ${label} template: ${list(detail(error, 'columns'))}. Check that you chose the right kind of file.`;
    case 'IMPORT_MISSING_COLUMNS':
      return `These required columns are missing: ${list(detail(error, 'columns'))}. Start from the ${label} template.`;
    case 'IMPORT_NO_ROWS':
      return 'The file has the column names but no rows. Add one record per row.';
    case 'IMPORT_TOO_MANY_ROWS': {
      const max = detail(error, 'max_rows');
      return `The file has more than ${typeof max === 'number' ? max.toLocaleString('en-US') : '20,000'} rows. Split it into smaller files.`;
    }
    default:
      return error.message;
  }
}

export type CommitProblem =
  | { type: 'busy'; message: string }
  | { type: 'stale'; message: string }
  | { type: 'row-failed'; message: string; reason: string }
  | { type: 'rows'; message: string }
  | { type: 'other'; message: string };

/**
 * `POST /api/admin/imports/commit` failures. In every case nothing was
 * written (contract "Errors"); busy ends in "Try again" (same commit), stale /
 * row-failed / row problems all end in "Preview again".
 */
export function describeCommitError(error: unknown, kind: ImportKind): CommitProblem {
  const shared = common(error);
  if (shared !== undefined || !(error instanceof ApiError)) return { type: 'other', message: shared ?? 'Something went wrong.' };
  const rows = list(detail(error, 'rows'));
  switch (error.code) {
    case 'IMPORT_BUSY':
      return { type: 'busy', message: 'Another import is running right now, so nothing was imported yet — try again in a moment.' };
    case 'IMPORT_PREVIEW_STALE':
      return {
        type: 'stale',
        message:
          'Nothing was imported because the file or the saved records changed after this preview (for example another import finished first) — preview again to see the current statuses.',
      };
    case 'IMPORT_ROW_FAILED': {
      const row = detail(error, 'row');
      return {
        type: 'row-failed',
        message: `Nothing was imported because row ${typeof row === 'number' ? row : '?'} was refused while saving (for example someone added the same record on a screen a moment ago) — preview again to see the current statuses.`,
        reason: error.message,
      };
    }
    case 'IMPORT_HAS_ERRORS':
      return { type: 'rows', message: `Nothing was imported: rows ${rows} have errors now. Preview again.` };
    case 'IMPORT_UNCONFIRMED_DUPLICATES':
      return { type: 'rows', message: `Nothing was imported: rows ${rows} are possible duplicates that were not ticked. Preview again.` };
    case 'IMPORT_CONFIRMATION_INVALID':
      return { type: 'rows', message: `Nothing was imported: rows ${rows} are no longer possible duplicates. Preview again.` };
    default:
      return { type: 'other', message: describePreviewError(error, kind) };
  }
}
