/**
 * Free-text rules of the purchaser screens (pur-1-contract 6.2 point 4, 9.4,
 * 13.4; review MINOR-10): the client refuses exactly the characters the
 * server's POS text rules refuse (backend/src/pos/domain/schemas.ts,
 * moved to platform/text/plain-text.ts by PUR-1), and names the field. The
 * server stays the final check.
 *
 * Refused: every control character (Cc — tab, newline …), U+2028 / U+2029,
 * the Braille blank U+2800, every Default_Ignorable_Code_Point (ZWSP, bidi
 * embeddings / overrides / isolates, the Arabic letter mark U+061C, BOM …)
 * and every other format character (Cf, e.g. U+FFF9), except ZWNJ / ZWJ /
 * LRM / RLM (U+200C … U+200F), which Urdu needs inside a word.
 */
export const REFUSED_CHARACTERS = /[\p{Cc}\u2028\u2029\u2800]|(?![\u200c-\u200f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/u;
const EDGE_JOINERS = /^[\s\u200c-\u200f]+|[\s\u200c-\u200f]+$/gu;

export function hasRefused(value: string): boolean {
  return REFUSED_CHARACTERS.test(value);
}

/** Same wording as the server (POS-1 re-check): the field is named. */
export function refusedMessage(field: string): string {
  return `${field} has a hidden or special character; please retype it.`;
}

export type TextCheck = { value: string | null } | { error: string };

/**
 * A short name (shop name, bill no.; server `nameText`): NFC, every space
 * character as one plain space, trimmed, joiners at the edges removed. Empty
 * → null when optional.
 */
export function checkNameText(raw: string, field: string, { min = 1, max, optional = false }: { min?: number; max: number; optional?: boolean }): TextCheck {
  if (hasRefused(raw)) return { error: refusedMessage(field) };
  const value = raw.normalize('NFC').replace(/\p{Zs}/gu, ' ').replace(/ {2,}/g, ' ').trim().replace(EDGE_JOINERS, '');
  if (value === '') return optional ? { value: null } : { error: `Enter the ${field.toLowerCase()}.` };
  if (!VISIBLE_CHARACTER.test(value)) return { error: `${field} must contain at least one visible character.` };
  if ([...value].length < min) return { error: `${field}: at least ${min} characters.` };
  if ([...value].length > max) return { error: `${field}: at most ${max} characters.` };
  return { value };
}

/**
 * Free text (reason, note; server `freeText`): the phone keyboards' variation
 * selectors U+FE0E / U+FE0F are dropped, trimmed; empty or invisible → null.
 */
export function checkFreeText(raw: string, field: string, { min = 1, max, optional = false }: { min?: number; max: number; optional?: boolean }): TextCheck {
  const stripped = raw.replace(/[\ufe0e\ufe0f]/gu, '');
  if (hasRefused(stripped)) return { error: refusedMessage(field) };
  const value = stripped.trim();
  if (value === '' || !VISIBLE_CHARACTER.test(value)) {
    return optional ? { value: null } : { error: `Enter the ${field.toLowerCase()}.` };
  }
  if ([...value].length < min) return { error: `${field}: at least ${min} characters.` };
  if ([...value].length > max) return { error: `${field}: at most ${max} characters.` };
  return { value };
}

/** The item's Urdu name (server `urduText(120)`): trimmed, empty → null; edge marks are kept. */
export function checkUrduName(raw: string, field = 'Urdu name', max = 120): TextCheck {
  const value = raw.trim();
  if (hasRefused(value)) return { error: refusedMessage(field) };
  if (value === '') return { value: null };
  if (!VISIBLE_CHARACTER.test(value)) return { error: `${field} must contain at least one visible character.` };
  if ([...value].length > max) return { error: `${field}: at most ${max} characters.` };
  return { value };
}

/** Line breaks typed into a text box become spaces (the server refuses control characters). */
export function oneLine(value: string): string {
  return value.replace(/\r\n|\r|\n/g, ' ');
}
