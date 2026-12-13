import { z } from 'zod';

/**
 * The free-text rules of RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md
 * 8.1, review m-3, RP-16): the POS text rules (POS-3 C-c, PUR-1 MINOR-10)
 * applied to the change and decision notes of a recipe, the note of a batch
 * and the reason of a reversal. Refused: every control character, U+2028 /
 * U+2029, U+2800 and every format / default-ignorable character except
 * U+200C – U+200F (ZWNJ, ZWJ, LRM, RLM, needed for Urdu). U+FE0E / U+FE0F
 * (phone keyboards) are removed; the text is trimmed. The class is the same
 * as POS's REFUSED_CHARACTERS (pos/domain/schemas.ts; a unit test compares
 * them); Inventory keeps its own copy so it does not depend on POS internals.
 * The database CHECKs *_plain_text are the backstop (controls, separators,
 * bidi controls).
 */
export const REFUSED_TEXT_CHARACTERS = /[\p{Cc}\u2028\u2029\u2800]|(?![\u200c-\u200f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/u;

export const stripVariationSelectors = (value: string) => value.replace(/[\ufe0e\ufe0f]/gu, '');
export const hasNoRefusedCharacter = (value: string) => !REFUSED_TEXT_CHARACTERS.test(value);
export const hasVisibleCharacter = (value: string) => VISIBLE_CHARACTER.test(value);
/** Characters as the database counts them (char_length: code points). */
export const codePoints = (value: string) => [...value].length;
export const refusedTextMessage = (field: string) => `${field} has a hidden or special character; please retype it.`;

/** True when `value`, as stored, follows the rules for a text of min … max characters. */
export function isPlainText(value: string, min: number, max: number): boolean {
  return value === value.trim() && hasNoRefusedCharacter(value) && hasVisibleCharacter(value)
    && codePoints(value) >= min && codePoints(value) <= max;
}

/**
 * Plain text of min … max characters (8.1): variation selectors removed,
 * trimmed, refused characters answered 400 VALIDATION_ERROR naming the
 * field. A text without any visible character counts as empty (→ min).
 */
export const plainText = (field: string, min: number, max: number) => z.string().max(4 * max)
  .overwrite(stripVariationSelectors).trim()
  .refine(hasNoRefusedCharacter, refusedTextMessage(field))
  .refine(value => hasVisibleCharacter(value) && codePoints(value) >= min && codePoints(value) <= max,
    `${field}: ${min} … ${max} characters`);
