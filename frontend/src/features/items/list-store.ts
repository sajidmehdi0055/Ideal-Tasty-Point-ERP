import { getSessionEpoch } from '../../lib/api-client';
import type { Item } from './types';

/**
 * Item Master shared list store (ADR-0021 D-01.1, audit slice E): the last
 * unsearched list is kept for the signed-in session. Back on All items after
 * a save, the list is shown at once with the saved item patched in, and read
 * again in the background (the server's answer then replaces it). Sign-out
 * drops it (session epoch).
 */
interface Held {
  epoch: number;
  items: Item[];
  truncated: boolean;
}

let held: Held | null = null;

export function heldItemList(): { items: Item[]; truncated: boolean } | null {
  if (held && held.epoch !== getSessionEpoch()) held = null;
  return held;
}

export function holdItemList(items: Item[], truncated: boolean): void {
  held = { epoch: getSessionEpoch(), items, truncated };
}

/** The API order: item name, then item code. */
function byNameThenCode(a: Item, b: Item): number {
  return a.item_name.localeCompare(b.item_name) || a.item_code.localeCompare(b.item_code);
}

/**
 * A saved item (create or edit answer) replaces its row or joins the list in
 * name order. On a capped list a new item past the last row is left out — the
 * server would not have listed it either.
 */
export function patchItemList(saved: Item): void {
  const current = heldItemList();
  if (!current) return;
  const rest = current.items.filter(item => item.id !== saved.id);
  const last = rest.at(-1);
  if (current.truncated && last && byNameThenCode(saved, last) > 0 && rest.length === current.items.length) {
    held = { ...held!, items: rest };
    return;
  }
  held = { ...held!, items: [...rest, saved].sort(byNameThenCode) };
}

export function forgetItemList(): void {
  held = null;
}
