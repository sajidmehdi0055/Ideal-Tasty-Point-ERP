/**
 * The file types of a document's photo or scan (Mahir 4.2 bill files; Mahir 10.1 voucher photos): one list for every
 * module, matching the media_type CHECKs of purchase_bill_file and acc_entry_file.
 */
export const UPLOAD_FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export type UploadFileType = (typeof UPLOAD_FILE_TYPES)[number];
export const UPLOAD_FILE_EXTENSION: Readonly<Record<UploadFileType, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf',
};
