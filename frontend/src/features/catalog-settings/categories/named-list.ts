import { createItemCategory, listItemCategories, updateItemCategory } from './api';
import type { ItemCategory } from './types';

/**
 * A branch named list (mahir-5.2-recipe-tools-contract.md 3.1, 4): a simple
 * list of names per branch — created, renamed, switched off / on, never
 * deleted. Item categories (Mahir 4.1) and recipe groups (Mahir 5.2) are two
 * configurations of the same panel and dialog.
 */
export interface NamedListRow {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface NamedListPatch {
  name?: string;
  active?: boolean;
}

/** What the New / Edit dialog needs of a list. */
export interface NamedListTexts {
  /** Lower-case singular and plural ("category", "categories"); the texts are built from them. */
  noun: readonly [string, string];
  /** A typical name ("Dairy"): the placeholder and the letter-case hint. */
  nameExample: string;
  /** Under the Active switch of the edit dialog. */
  inactiveHint: string;
  /** Server codes: name taken (409), row gone (404). */
  duplicateCode: string;
  notFoundCode: string;
}

export interface NamedListConfig<T extends NamedListRow> extends NamedListTexts {
  /** Table settings id (columns, widths, density are remembered per screen). */
  screenId: string;
  description: string;
  /** Empty-list help ("Add categories to group your items, …"). */
  emptyMessage: string;
  /** The count column ("Items") and its value per row. */
  countLabel: string;
  countOf: (row: T) => number;
  list: () => Promise<T[]>;
  create: (input: { name: string }) => Promise<T>;
  update: (id: string, patch: NamedListPatch) => Promise<T>;
}

/** Server rule (contracts 4.1 and 5.2): 1–60 characters after trimming. */
export const NAMED_LIST_NAME_MAX = 60;

/** "category" → "Category". */
export function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Mahir 4.1 item categories (contract 5.1, D-12). */
export const ITEM_CATEGORY_LIST: NamedListConfig<ItemCategory> = {
  screenId: 'item-categories',
  noun: ['category', 'categories'],
  description: 'Groups for the items of this branch. Names are unique; a category is never deleted, only made inactive.',
  emptyMessage: 'Add categories to group your items, for example Dairy or Spices.',
  countLabel: 'Items',
  countOf: row => row.item_count,
  nameExample: 'Dairy',
  inactiveHint: 'Categories are never deleted. An inactive category keeps its items but cannot be chosen for another item.',
  duplicateCode: 'DUPLICATE_ITEM_CATEGORY_NAME',
  notFoundCode: 'ITEM_CATEGORY_NOT_FOUND',
  list: () => listItemCategories(),
  create: createItemCategory,
  update: updateItemCategory,
};
