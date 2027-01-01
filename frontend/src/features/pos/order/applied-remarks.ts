import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import { storage } from './send-store';

/**
 * CRM-6 R-12 (PKQ-373): which texts of the cart's kitchen remark came from the picked customer with "Lagayein".
 * Another (or no) customer takes exactly these out again; what the cashier wrote himself stays.
 */
export interface AppliedRemarks {
  customerId: string;
  texts: string[];
}

const DRAFT_KEY = (draftId: string) => `itp-pos-draft-applied:${draftId}`;
const SEPARATOR = /[,.;:|]/;

/** Where `text` stands on its own (between separators), or -1: a text the cashier wrote on ("Extra chutney zyada") is his. */
function partAt(remark: string, text: string): number {
  for (let at = remark.indexOf(text); at !== -1; at = remark.indexOf(text, at + 1)) {
    const before = remark.slice(0, at).trimEnd();
    const after = remark.slice(at + text.length).trimStart();
    const startsPart = before === '' || SEPARATOR.test(before.at(-1)!) || /\n\s*$/.test(remark.slice(0, at));
    const endsPart = after === '' || SEPARATOR.test(after[0]!) || /^\s*\n/.test(remark.slice(at + text.length));
    if (startsPart && endsPart) return at;
  }
  return -1;
}

/** The remark without the applied texts, longest first (one may hold the other). */
export function withoutApplied(remark: string, texts: readonly string[]): string {
  return [...texts]
    .sort((a, b) => b.length - a.length)
    .reduce((rest, text) => {
      const at = text === '' ? -1 : partAt(rest, text);
      if (at === -1) return rest;
      const before = rest.slice(0, at).replace(/[\s,;]+$/, '');
      const after = rest.slice(at + text.length).replace(/^[\s,.;:|]+/, '');
      return before && after ? `${before}, ${after}` : before || after;
    }, remark);
}

/** A held order keeps the mark in this browser tab only (the server's draft has no place for it). */
export function keepDraftApplied(draftId: string, applied: AppliedRemarks | null): void {
  const store = storage();
  if (store && applied && applied.texts.length > 0) safeStorageSet(store, DRAFT_KEY(draftId), JSON.stringify(applied));
}

/** The mark of a held order that comes back or is removed; it is forgotten here. */
export function takeDraftApplied(draftId: string): AppliedRemarks | null {
  const store = storage();
  const kept = store ? safeStorageGet(store, DRAFT_KEY(draftId)) : null;
  if (!store || !kept) return null;
  try {
    store.removeItem(DRAFT_KEY(draftId));
    const value = JSON.parse(kept) as Partial<AppliedRemarks> | null;
    if (!value || typeof value.customerId !== 'string' || !Array.isArray(value.texts)) return null;
    return { customerId: value.customerId, texts: value.texts.filter(text => typeof text === 'string') };
  } catch {
    return null;
  }
}
