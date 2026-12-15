import { z } from 'zod';

/**
 * Plain-text rules shared by every module (moved unchanged from
 * pos/domain/schemas.ts and order-schemas.ts by PUR-1, pur-1-contract.md 5,
 * review MINOR-10; POS re-exports them). Inventory imports them from here.
 */

/**
 * Characters refused in every name and Urdu name (contract 5.1; POS-1 re-check,
 * pos-2-contract 19; review fix S-MINOR-1, 20): every control character (Cc),
 * the line / paragraph separators U+2028 / U+2029, the Braille blank U+2800 and
 * every Default_Ignorable_Code_Point (soft hyphen, combining grapheme joiner,
 * Arabic letter mark, Hangul fillers, ZWSP, bidi embeddings / overrides /
 * isolates, word joiner and invisible operators, variation selectors, BOM, tags
 * …) and, since POS-3 (pos-3-contract.md 15 item 6, C-a), every other format
 * character (\p{Cf}: Arabic number signs U+0600 – 0605, U+06DD, interlinear
 * annotation U+FFF9 – FFFB …) except ZWNJ / ZWJ / LRM / RLM (U+200C … U+200F):
 * Urdu needs those inside a name. Order free text uses the same set
 * (order-schemas.ts), except that it strips the variation selectors U+FE0E /
 * U+FE0F of phone keyboards (C-c).
 */
export const REFUSED_CHARACTERS = /[\p{Cc}\u2028\u2029\u2800]|(?![\u200c-\u200f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
export const noRefused = (value: string) => !REFUSED_CHARACTERS.test(value);
/** Plain staff wording naming the field, one full stop (POS-1 re-check, pos-2-contract 19; C-d). */
export const refusedMessage = (field: string) => `${field} has a hidden or special character; please retype it.`;
export const REFUSED_MESSAGE = refusedMessage('Name');
/**
 * At least one visible character: not only white space, format characters
 * (ZWNJ, RLM, word joiner …), controls, Hangul fillers or the Braille blank
 * U+2800 (which look blank).
 */
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/u;
export const hasVisible = (value: string) => VISIBLE_CHARACTER.test(value);
export const VISIBLE_MESSAGE = 'must contain at least one visible character';

/**
 * ZWNJ, ZWJ, LRM and RLM (and white space) at the start or end of a name are
 * removed (POS-1 re-check, pos-2-contract 19): "Grill" and "Grill" + ZWNJ are
 * one name. Inside a name they stay. The database compares names with
 * `pos_name_key(name)`, which also ignores them inside (migrations
 * 202612130005 / 202612130020), so look-alike duplicates are refused as DUPLICATE_*.
 */
const EDGE_JOINERS = /^[\s\u200c-\u200f]+|[\s\u200c-\u200f]+$/gu;
export const stripEdgeJoiners = (value: string) => value.replace(EDGE_JOINERS, '');
/** Every space separator as U+0020 and runs of spaces collapsed (C-a): the stored name has single plain spaces. */
export const plainSpaces = (value: string) => value.replace(/\p{Zs}/gu, ' ').replace(/ {2,}/g, ' ');

/**
 * Required English text (names, sizes, part labels): NFC, every space
 * separator as one plain space (runs collapsed), trimmed, edge joiners
 * removed, 1 … max characters.
 */
export const nameText = (max: number) => z.string().overwrite(value => plainSpaces(value.normalize('NFC'))).trim().overwrite(stripEdgeJoiners)
  .min(1).max(max).refine(noRefused, REFUSED_MESSAGE).refine(hasVisible, VISIBLE_MESSAGE);
/** Optional Urdu text: trimmed, empty -> null, same max. (Edge marks kept: a leading RLM is valid Urdu text.) */
export const urduText = (max: number) => z.string().trim().max(max).refine(noRefused, refusedMessage('Urdu name'))
  .refine(value => value === '' || hasVisible(value), VISIBLE_MESSAGE)
  .transform(value => (value === '' ? null : value)).nullable();

/** U+FE0E / U+FE0F (text / emoji presentation), added by phone keyboards after an emoji or a symbol. */
export const stripVariationSelectors = (value: string) => value.replace(/[\ufe0e\ufe0f]/gu, '');

/**
 * Optional text (6.1): trimmed, 1 … max characters; the refused characters of
 * names (controls, separators, U+2800, the default-ignorable and format
 * characters other than ZWNJ / ZWJ / LRM / RLM; review fix S-MINOR-2,
 * contract 20) are refused, except the emoji / text variation selectors
 * U+FE0E / U+FE0F that phone keyboards add, which are removed (POS-3 C-c);
 * text without any visible character (empty, or only white space / ZWNJ / RLM
 * …) -> null, so a required field (delivery name and address) then answers
 * 400. The refusal names the field (C-d).
 */
export const freeText = (max: number, field: string) => z.string().overwrite(stripVariationSelectors).trim().max(max)
  .refine(noRefused, refusedMessage(field))
  .transform(value => (hasVisible(value) ? value : null));

/** Characters as the database counts them (char_length: code points). */
export const codePoints = (value: string) => [...value].length;

/**
 * True when `value`, as stored, follows the plain-text rules for a text of
 * min … max characters (trimmed, no refused character, one visible character).
 */
export function isPlainText(value: string, min: number, max: number): boolean {
  return value === value.trim() && noRefused(value) && hasVisible(value)
    && codePoints(value) >= min && codePoints(value) <= max;
}

/**
 * Plain text of min … max characters (RCP-1 / PRD-0, rcp-1-prd-0-contract.md
 * 8.1, review m-3, RP-16; moved from inventory/domain/free-text.ts): variation
 * selectors removed, trimmed, refused characters answered 400 VALIDATION_ERROR
 * naming the field. A text without any visible character counts as empty
 * (→ min). Used for the notes of a recipe or a batch and the reason of a
 * reversal; the database CHECKs *_plain_text are the backstop.
 */
export const plainText = (field: string, min: number, max: number) => z.string().max(4 * max)
  .overwrite(stripVariationSelectors).trim()
  .refine(noRefused, refusedMessage(field))
  .refine(value => hasVisible(value) && codePoints(value) >= min && codePoints(value) <= max,
    `${field}: ${min} … ${max} characters`);
