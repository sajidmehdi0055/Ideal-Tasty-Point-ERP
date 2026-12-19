import type { NamedListPatch } from './named-list';

/** Mahir 4.1 item categories (docs/engineering/mahir-4.1-prices-levels-contract.md 5.1, D-12). */
export interface ItemCategory {
  id: string;
  name: string;
  active: boolean;
  /** Items of the branch in this category. */
  item_count: number;
  created_at: string;
  updated_at: string;
}

export type ItemCategoryPatch = NamedListPatch;
