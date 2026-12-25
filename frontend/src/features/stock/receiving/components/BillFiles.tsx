import { useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../../../../design-system/components';
import { CircleAlertIcon, PlusIcon } from '../../../../design-system/icons';
import { ApiError, saveDownload } from '../../../../lib/api-client';
import { formatDateTime } from '../../../../lib/format';
import { newIdempotencyKey } from '../../../../lib/idempotency';
import { IMAGE_ACCEPT, PDF_TYPE, prepareFile, uploadWithRetry } from '../../../../shared/files/file-pipeline';
import { useFileUrl } from '../../../../shared/files/file-url';
import { fetchBillFile, uploadBillFile } from '../api';
import { BILL_FILE_TYPES, MAX_BILL_FILE_BYTES, MAX_BILL_FILES, type BillFile } from '../types';

/** Mahir 4.2 F-1 / F-2, D-7: bill photos and PDFs (0–5 per bill, insert-only). */
export const BILL_FILE_ACCEPT = `${IMAGE_ACCEPT},${PDF_TYPE}`;
export const BILL_FILE_RATE_LIMITED = 'BILL_FILE_RATE_LIMITED';
export const PHOTO_NOT_SAVED_MESSAGE = 'Photo not saved — add it from the bill';
const RULES = { maxBytes: MAX_BILL_FILE_BYTES, allowedTypes: BILL_FILE_TYPES };
const MAX_MB = MAX_BILL_FILE_BYTES / (1024 * 1024);

/** A file the browser cannot send, before any upload (type and PDF size; images are shrunk first). */
export function checkPickedFile(file: File): string | null {
  if (file.type === PDF_TYPE) return file.size > MAX_BILL_FILE_BYTES ? `${file.name} is over ${MAX_MB} MB.` : null;
  if (!file.type.startsWith('image/')) return `${file.name} is not a photo or PDF.`;
  return null;
}

/** Plain-English text of a failed upload (contract 5.4 codes). */
export function describeBillFileError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'The file could not be uploaded.';
  switch (error.code) {
    case 'NETWORK_ERROR':
      return 'Cannot reach the server. Try again on the restaurant WiFi.';
    case 'BILL_FILE_TOO_LARGE':
      return `The file is over ${MAX_MB} MB.`;
    case 'BILL_FILE_TYPE_NOT_ALLOWED':
    case 'BILL_FILE_INVALID':
      return 'The server could not read this file. Use a clear photo or a PDF.';
    case 'BILL_FILE_LIMIT':
      return `A bill can have at most ${MAX_BILL_FILES} files.`;
    case BILL_FILE_RATE_LIMITED:
      return 'The server is busy with files. Try again in a minute.';
    case 'BILL_FILE_STORAGE_UNAVAILABLE':
      return 'The server cannot store bill files right now. Tell the Owner.';
    case 'PURCHASE_BILL_NOT_FOUND':
      return 'This bill was not found in your branch.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'This upload was already used for another file. Add the file again.';
  }
  if (error.status === 403) return 'You do not have permission to add bill files.';
  return `The file could not be uploaded. (${error.status} · ${error.code})`;
}

const PREPARE_MESSAGES = {
  TOO_LARGE: `is over ${MAX_MB} MB.`,
  NOT_ALLOWED: 'is not a photo or PDF.',
  UNREADABLE: 'could not be opened. Take the photo again.',
} as const;

export interface BillFilesUploadResult {
  saved: BillFile[];
  failed: { name: string; message: string }[];
}

/** Mahir 10.1: the files of another document on the same store, limits and codes (voucher photos of an accounting entry). */
export interface FileTransport {
  upload: (documentId: string, body: Blob, mediaType: string, idempotencyKey: string) => Promise<BillFile>;
  fetch: (documentId: string, fileId: string) => Promise<Blob>;
  describe: (error: unknown) => string;
  /** The button and the empty text in the document's own words; default: the bill's. */
  labels?: { add: string; empty: string };
}
const BILL_TRANSPORT: FileTransport = { upload: uploadBillFile, fetch: fetchBillFile, describe: describeBillFileError };

/** Shrinks each image, then uploads the files one key each (at most 2 at a time; 429 waited out). Never throws. */
export async function uploadBillFiles(billId: string, files: File[], transport: FileTransport = BILL_TRANSPORT): Promise<BillFilesUploadResult> {
  const result: BillFilesUploadResult = { saved: [], failed: [] };
  await Promise.all(
    files.map(async file => {
      const prepared = await prepareFile(file, RULES);
      if (!prepared.ok) {
        result.failed.push({ name: file.name, message: `${file.name} ${PREPARE_MESSAGES[prepared.reason]}` });
        return;
      }
      const key = newIdempotencyKey();
      try {
        const saved = await uploadWithRetry(() => transport.upload(billId, prepared.blob, prepared.mediaType, key), {
          rateLimitedCode: BILL_FILE_RATE_LIMITED,
        });
        result.saved.push(saved);
      } catch (error) {
        result.failed.push({ name: file.name, message: transport.describe(error) });
      }
    }),
  );
  return result;
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface BillFilePickerProps {
  files: File[];
  onChange: (files: File[]) => void;
  disabled: boolean;
}

/** Before Save: the files chosen for the new bill. They upload right after the receipt is saved. */
export function BillFilePicker({ files, onChange, disabled }: BillFilePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string>();

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = '';
    const problems = chosen.map(checkPickedFile).filter((text): text is string => text !== null);
    const accepted = chosen.filter(file => checkPickedFile(file) === null);
    const room = MAX_BILL_FILES - files.length;
    if (accepted.length > room) problems.push(`A bill can have at most ${MAX_BILL_FILES} files.`);
    setError(problems.length > 0 ? problems.join(' ') : undefined);
    if (room > 0 && accepted.length > 0) onChange([...files, ...accepted.slice(0, room)]);
  }

  return (
    <section aria-label="Bill ki photo" className="flex flex-col gap-2 rounded-control border border-dashed border-line-strong px-3.5 py-3">
      <div className="flex items-center gap-3">
        <div className="flex flex-col">
          <span className="text-[13px] font-bold text-ink">Bill ki photo</span>
          <span className="text-[11px] text-ink-muted">
            Camera ya file (photo / PDF) · optional · up to {MAX_BILL_FILES}, {MAX_MB} MB each
          </span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || files.length >= MAX_BILL_FILES}
        >
          <PlusIcon className="h-3.5 w-3.5" />
          Lagao
        </Button>
        <input
          ref={inputRef}
          type="file"
          accept={BILL_FILE_ACCEPT}
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-label="Choose bill files"
          onChange={pick}
        />
      </div>
      {files.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label="Chosen bill files">
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-ink">{file.name}</span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-ink-muted">{sizeText(file.size)}</span>
                <Button
                  variant="danger-text"
                  size="xs"
                  onClick={() => onChange(files.filter((_, at) => at !== index))}
                  disabled={disabled}
                  aria-label={`Remove ${file.name}`}
                >
                  Remove
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-danger-600">
          {error}
        </p>
      ) : null}
    </section>
  );
}

interface BillFilesProps {
  billId: string;
  /** Name for downloads, e.g. "GR-000123". */
  label: string;
  files: BillFile[];
  /** receipt.create + purchase.view: "Add photo". */
  canAdd: boolean;
  onAdded: (files: BillFile[]) => void;
  /** Default: the purchase bill's routes. */
  transport?: FileTransport;
}

/** After Save (receipt detail): the bill's files, and "Add photo" while fewer than 5. Files are never changed or removed (D-7). */
export function BillFiles({ billId, label, files, canAdd, onAdded, transport = BILL_TRANSPORT }: BillFilesProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>();

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = '';
    const problems = chosen.map(checkPickedFile).filter((text): text is string => text !== null);
    const accepted = chosen.filter(file => checkPickedFile(file) === null);
    const room = MAX_BILL_FILES - files.length;
    if (accepted.length > room) problems.push(`A bill can have at most ${MAX_BILL_FILES} files.`);
    const toSend = accepted.slice(0, Math.max(0, room));
    setError(problems.length > 0 ? problems.join(' ') : undefined);
    if (toSend.length === 0) return;
    setUploading(true);
    const result = await uploadBillFiles(billId, toSend, transport);
    setUploading(false);
    if (result.saved.length > 0) onAdded(result.saved);
    if (result.failed.length > 0) setError([...problems, ...result.failed.map(entry => entry.message)].join(' '));
  }

  return (
    <section aria-label="Bill files" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs font-semibold text-ink">
          Bill ki photo <span className="font-normal text-ink-muted">({files.length})</span>
        </h3>
        {canAdd && files.length < MAX_BILL_FILES ? (
          <>
            <Button variant="secondary" size="xs" onClick={() => inputRef.current?.click()} loading={uploading}>
              <PlusIcon className="h-3.5 w-3.5" />
              {transport.labels?.add ?? 'Add photo'}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept={BILL_FILE_ACCEPT}
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-label="Choose bill files to add"
              onChange={event => void pick(event)}
            />
          </>
        ) : null}
      </div>
      {files.length === 0 ? (
        <p className="rounded-control bg-canvas-sunken px-3 py-2 text-xs text-ink-muted">{transport.labels?.empty ?? 'No photo or PDF on this bill.'}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {files.map((file, index) => (
            <li key={file.id}>
              <BillFileTile billId={billId} file={file} name={`${label}-${index + 1}`} fetchFile={transport.fetch} />
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-xs font-medium text-danger-600">
          <CircleAlertIcon className="mt-px h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
    </section>
  );
}

function BillFileTile({ billId, file, name, fetchFile }: { billId: string; file: BillFile; name: string; fetchFile: FileTransport['fetch'] }) {
  const isPdf = file.media_type === PDF_TYPE;
  const title = `${name} · ${sizeText(file.size_bytes)} · ${file.uploaded_by_name}, ${formatDateTime(file.created_at)}`;
  const source = isPdf ? null : { key: `bill-file:${file.id}`, fetch: () => fetchFile(billId, file.id), rateLimitedCode: BILL_FILE_RATE_LIMITED };
  const image = useFileUrl(source);
  const [downloading, setDownloading] = useState<'idle' | 'loading' | 'error'>('idle');
  const tile = 'flex h-16 w-16 items-center justify-center overflow-hidden rounded-control border border-line bg-canvas-sunken text-[11px] font-bold';

  if (isPdf) {
    return (
      <button
        type="button"
        title={title}
        aria-label={`Download ${name} (PDF)`}
        className={`${tile} ${downloading === 'error' ? 'text-danger-600' : 'text-primary-700'} hover:border-primary-500`}
        onClick={() => {
          setDownloading('loading');
          fetchFile(billId, file.id)
            .then(blob => {
              saveDownload({ blob, filename: `${name}.pdf` });
              setDownloading('idle');
            })
            .catch(() => setDownloading('error'));
        }}
      >
        {downloading === 'loading' ? '…' : downloading === 'error' ? 'Retry' : 'PDF'}
      </button>
    );
  }
  if (image.status === 'ready') {
    return (
      <a href={image.url} target="_blank" rel="noopener noreferrer" title={title} aria-label={`Open ${name}`} className={`${tile} hover:border-primary-500`}>
        <img src={image.url} alt={name} className="h-full w-full object-cover" />
      </a>
    );
  }
  if (image.status === 'error') {
    return (
      <button type="button" title={title} aria-label={`Retry ${name}`} onClick={image.retry} className={`${tile} text-danger-600`}>
        Retry
      </button>
    );
  }
  return (
    <span className={`${tile} text-ink-muted`} title={title} role="status" aria-label={`Loading ${name}`}>
      …
    </span>
  );
}
