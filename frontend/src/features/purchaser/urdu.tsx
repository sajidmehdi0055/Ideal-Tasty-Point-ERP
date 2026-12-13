/** System fonts first; Urdu fonts only when installed (the POS-1 stack; no font file or package). */
export const URDU_FONT_STACK =
  "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Nastaliq Urdu', 'Noto Naskh Arabic', 'Jameel Noori Nastaleeq', sans-serif";

/**
 * The item's Urdu name (pur-1-contract 9.4, 13.1; owner PKQ-78 / O-2): inside
 * <bdi lang="ur" dir="rtl"> so a mixed line keeps its order; nothing at all
 * when the item has none. Never put into an HTTP header.
 */
export function UrduName({ value, className = '' }: { value: string | null | undefined; className?: string }) {
  if (!value) return null;
  return (
    <bdi lang="ur" dir="rtl" className={className} style={{ fontFamily: URDU_FONT_STACK }}>
      {value}
    </bdi>
  );
}
