/**
 * PDF container check for uploaded files (Mahir 4.2 bill files, docs/engineering/mahir-4.2-purchase-bill-contract.md
 * 5.4): the bytes start with `%PDF-` and `%%EOF` appears in the last 1 KiB. Nothing else is parsed (no PDF library,
 * no dependency); the file is stored as sent and served only as a download with sandbox headers (contract 12).
 */
export const PDF_TYPE = 'application/pdf';
const HEADER = Buffer.from('%PDF-', 'latin1');
const TRAILER = Buffer.from('%%EOF', 'latin1');
const TAIL_BYTES = 1024;

/** True when the bytes look like a complete PDF file (header and end-of-file marker). */
export function isPdf(bytes: Buffer): boolean {
  if (bytes.length < HEADER.length + TRAILER.length) return false;
  if (!bytes.subarray(0, HEADER.length).equals(HEADER)) return false;
  return bytes.subarray(Math.max(0, bytes.length - TAIL_BYTES)).includes(TRAILER);
}

/** True when the bytes start like a PDF (used to tell "not a PDF at all" from "a cut-off PDF"). */
export function startsLikePdf(bytes: Buffer): boolean {
  return bytes.length >= HEADER.length && bytes.subarray(0, HEADER.length).equals(HEADER);
}
