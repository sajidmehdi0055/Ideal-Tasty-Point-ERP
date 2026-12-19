/** Types from docs/engineering/import-contract.md (ADR-0017 D-01). */

export type ImportKind =
  | 'units'
  | 'brands'
  | 'suppliers'
  | 'locations'
  | 'items'
  | 'pack_variants'
  | 'opening_stock'
  | 'menu_recipes'
  | 'batch_recipes'
  | 'menu_sizes'
  | 'menu_prices';
/** UPDATE / UNCHANGED: Mahir 3.7 menu kinds only (they change existing sizes and prices, never create records). */
export type RowStatus = 'NEW' | 'ALREADY_EXISTS' | 'DUPLICATE_IN_FILE' | 'POSSIBLE_DUPLICATE' | 'ERROR' | 'UPDATE' | 'UNCHANGED';

export interface ImportIssue {
  field: string | null;
  message: string;
}

export interface ImportRow {
  /** Spreadsheet row number; the header is row 1. */
  row: number;
  status: RowStatus;
  values: Record<string, string>;
  issues: ImportIssue[];
}

export interface ImportSummary {
  total: number;
  new: number;
  already_exists: number;
  duplicate_in_file: number;
  possible_duplicate: number;
  error: number;
  /** 3.7: UPDATE / UNCHANGED rows (menu kinds; the server sends 0 for the others). */
  update?: number;
  unchanged?: number;
}

export interface ImportPreview {
  kind: ImportKind;
  file_name: string;
  file_sha256: string;
  checksum: string;
  columns: string[];
  summary: ImportSummary;
  rows: ImportRow[];
}

export interface ImportBatch {
  id: string;
  kind: ImportKind;
  file_name: string;
  file_sha256: string;
  rows_total: number;
  rows_new: number;
  rows_skipped: number;
  branch_id: string;
  actor_user_id: string;
  created_at: string;
}

export interface PreviewRequest {
  kind: ImportKind;
  file_name: string;
  csv: string;
}

export interface CommitRequest extends PreviewRequest {
  checksum: string;
  confirmed_rows?: number[];
}

/** The CSV text may be at most 5 MB (UTF-8 bytes) — contract "Flow"; checked here before sending. */
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

export interface ImportStep {
  kind: ImportKind;
  label: string;
  /** Singular/plural noun for counts ("12 units"). */
  noun: [string, string];
  /** What the file holds, in plain words (facts from backend/import-templates/README.md). */
  hint: string;
  /** 3.7: the kind changes existing records (UPDATE / UNCHANGED rows) instead of adding new ones. */
  updates?: boolean;
}

/**
 * The import order of the contract: a file may only refer to records that are
 * already in the database, so units come first and opening stock last.
 * Templates are served from /import-templates/<kind>.csv — exact copies of
 * backend/import-templates/<kind>.csv (a test keeps them identical).
 */
export const IMPORT_STEPS: readonly ImportStep[] = [
  { kind: 'units', label: 'Units', noun: ['unit', 'units'], hint: 'Units of measure and their type, e.g. KG (weight), DOZEN (count).' },
  { kind: 'brands', label: 'Brands', noun: ['brand', 'brands'], hint: 'Brand names. A brand name cannot be changed later.' },
  { kind: 'suppliers', label: 'Suppliers', noun: ['supplier', 'suppliers'], hint: 'Traders you buy from: name, contact, Cash or Credit.' },
  {
    kind: 'locations',
    label: 'Locations',
    noun: ['location', 'locations'],
    hint: 'Stores, kitchens and freezers. A freezer names its store or kitchen.',
  },
  { kind: 'items', label: 'Items', noun: ['item', 'items'], hint: 'Item Master: name, item type, base unit and brand.' },
  {
    kind: 'pack_variants',
    label: 'Pack variants',
    noun: ['pack variant', 'pack variants'],
    hint: 'Pack sizes of an item, e.g. a 25 KG bag of rice.',
  },
  {
    kind: 'opening_stock',
    label: 'Opening stock',
    noun: ['opening stock row', 'opening stock rows'],
    hint: 'Starting quantity of an item at a location, in its base unit.',
  },
  // Mahir 5.2 (mahir-5.2-recipe-tools-contract.md 3.3): one row = one recipe line; first recipes only.
  {
    kind: 'menu_recipes',
    label: 'Menu recipes',
    noun: ['recipe line', 'recipe lines'],
    hint: 'Recipe lines of menu sizes and add-ons: stock item and quantity per line. Recipes that already exist are skipped.',
  },
  {
    kind: 'batch_recipes',
    label: 'Batch recipes',
    noun: ['recipe line', 'recipe lines'],
    hint: 'Batch recipes of WIP items: output per batch, then stock item, quantity and waste % per line.',
  },
  // Mahir 3.7 (mahir-3.7-menu-export-import-contract.md I-1): the menu export read back; existing records are changed.
  {
    kind: 'menu_sizes',
    label: 'Menu sizes',
    noun: ['size', 'sizes'],
    hint: 'The menu Items export, changed: Urdu size name, variant, on / off and price of existing sizes (by item code + size).',
    updates: true,
  },
  {
    kind: 'menu_prices',
    label: 'Menu prices',
    noun: ['price', 'prices'],
    hint: 'The menu Items or Add-ons export, changed: prices of existing sizes (code + size) and add-ons (group + add-on).',
    updates: true,
  },
];

export function isImportKind(value: string | null): value is ImportKind {
  return IMPORT_STEPS.some(step => step.kind === value);
}

export function stepFor(kind: ImportKind): ImportStep {
  return IMPORT_STEPS.find(step => step.kind === kind) ?? IMPORT_STEPS[0]!;
}

export function templateUrl(kind: ImportKind): string {
  return `/import-templates/${kind}.csv`;
}

export const ROW_STATUS_ORDER: readonly RowStatus[] = ['NEW', 'ALREADY_EXISTS', 'DUPLICATE_IN_FILE', 'POSSIBLE_DUPLICATE', 'ERROR'];
/** 3.7: the statuses a menu file's rows can have. */
export const UPDATE_STATUS_ORDER: readonly RowStatus[] = ['UPDATE', 'UNCHANGED', 'ERROR'];

export function statusOrderFor(kind: ImportKind): readonly RowStatus[] {
  return stepFor(kind).updates ? UPDATE_STATUS_ORDER : ROW_STATUS_ORDER;
}

export const ROW_STATUS_LABELS: Record<RowStatus, string> = {
  NEW: 'New',
  ALREADY_EXISTS: 'Already exists',
  DUPLICATE_IN_FILE: 'Duplicate in file',
  POSSIBLE_DUPLICATE: 'Possible duplicate',
  ERROR: 'Error',
  UPDATE: 'Will change',
  UNCHANGED: 'No change',
};

/** Summary count for a status (the summary uses snake_case keys). */
export function countOf(summary: ImportSummary, status: RowStatus): number {
  switch (status) {
    case 'NEW':
      return summary.new;
    case 'ALREADY_EXISTS':
      return summary.already_exists;
    case 'DUPLICATE_IN_FILE':
      return summary.duplicate_in_file;
    case 'POSSIBLE_DUPLICATE':
      return summary.possible_duplicate;
    case 'ERROR':
      return summary.error;
    case 'UPDATE':
      return summary.update ?? 0;
    case 'UNCHANGED':
      return summary.unchanged ?? 0;
  }
}
