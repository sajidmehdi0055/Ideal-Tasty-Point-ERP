/** System fonts first; Urdu fonts only when installed (the POS-1 stack; no font file or package). */
export const URDU_FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Nastaliq Urdu', 'Noto Naskh Arabic', 'Jameel Noori Nastaleeq', sans-serif";

/**
 * The item's Urdu name (owner PKQ-78 / O-2): inside <bdi lang="ur" dir="rtl">
 * so a mixed line keeps its order; nothing at all when the item has none.
 * Never put into an HTTP header.
 */
export function UrduName({ value, className = '' }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  return (
    <bdi lang="ur" dir="rtl" className={className} style={{ fontFamily: URDU_FONT_STACK }}>
      {value}
    </bdi>
  );
}

/**
 * The client refuses exactly the characters the server's plain-text rules
 * refuse (backend platform/text/plain-text.ts); the server stays the final
 * check. Refused: every control character (Cc), U+2028 / U+2029, the Braille
 * blank U+2800, every Default_Ignorable_Code_Point and every other format
 * character (Cf), except ZWNJ / ZWJ / LRM / RLM (U+200C … U+200F), which Urdu
 * needs inside a word.
 */
const REFUSED_CHARACTERS = /[\p{Cc}\u2028\u2029\u2800]|(?![\u200c-\u200f])[\p{Default_Ignorable_Code_Point}\p{Cf}]/u;
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/u;

export type UrduNameCheck = { value: string | null } | { error: string };

/** The item's Urdu name (server `urduText(120)`): trimmed, empty → null; edge marks are kept. */
export function checkUrduName(raw: string, field = 'Urdu name', max = 120): UrduNameCheck {
  const value = raw.trim();
  if (REFUSED_CHARACTERS.test(value)) return { error: `${field} has a hidden or special character; please retype it.` };
  if (value === '') return { value: null };
  if (!VISIBLE_CHARACTER.test(value)) return { error: `${field} must contain at least one visible character.` };
  if ([...value].length > max) return { error: `${field}: at most ${max} characters.` };
  return { value };
}
