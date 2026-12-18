/**
 * Free text of RCP-1 / PRD-0 (change and decision notes, batch note, reversal
 * reason): the POS text rules (contract 8.1; POS-3 C-c, PUR-1 MINOR-10).
 * Refused: every control character, U+2028 / U+2029, U+2800 and every format
 * or default-ignorable character except ZWNJ / ZWJ / LRM / RLM (U+200C –
 * U+200F, needed for Urdu); the variation selectors U+FE0E / U+FE0F of phone
 * keyboards are stripped; the text is trimmed. The server checks the same
 * again (400 VALIDATION_ERROR naming the field); this is early feedback only.
 */
export const REFUSED_CHARACTERS = /[\p{Cc}\u2028\u2029\u2800]|(?![\u200c-\u200f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;

/** What the server stores: variation selectors stripped, trimmed. */
export function cleanFreeText(raw: string): string {
  return raw.replace(/[\uFE0E\uFE0F]/g, '').trim();
}

/** Length in characters (code points), as the server counts. */
export function textLength(text: string): number {
  return [...text].length;
}

/**
 * An error text for the field, or null when the value is fine. An empty
 * value is fine unless `required`.
 */
export function freeTextError(raw: string, field: string, min: number, max: number, required = false): string | null {
  const text = cleanFreeText(raw);
  if (text === '') return required ? `${field} is required (${min} to ${max} characters).` : null;
  if (REFUSED_CHARACTERS.test(text)) return `${field} has a hidden or special character; please retype it.`;
  const length = textLength(text);
  if (length < min || length > max) return `${field}: ${min} to ${max} characters.`;
  return null;
}

/**
 * Mahir 5.3 batch instructions ("Banane ka tareeqa"): plain text, 1 … 2000
 * characters, line breaks allowed ("\r\n" → "\n"), otherwise the rules above.
 */
export function cleanInstructions(raw: string): string {
  return cleanFreeText(raw.replace(/\r\n?/g, '\n'));
}

export function instructionsError(raw: string, max: number): string | null {
  const text = cleanInstructions(raw);
  if (text === '') return null;
  if (REFUSED_CHARACTERS.test(text.replace(/\n/g, ''))) return 'Instructions have a hidden or special character; please retype them.';
  if (textLength(text) > max) return `Instructions: at most ${max} characters.`;
  return null;
}
